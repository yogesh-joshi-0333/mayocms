/**
 * @module services/shared/security-scanner.ts
 * @description Static security scanner for uploaded plugins & themes, plus a
 * locked-down Node.js `vm` sandbox for executing third-party plugin code without
 * filesystem, shell, or process access.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { Router, type Request, type Response } from 'express';

export interface SecurityFinding {
  file: string;
  severity: 'critical' | 'warning';
  rule: string;
  message: string;
}

export interface SecurityScanReport {
  status: 'safe' | 'warning' | 'blocked';
  scannedFiles: number;
  findings: SecurityFinding[];
}

const SCANNABLE_EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.ts', '.mts', '.cts', '.astro']);

const CRITICAL_RULES: Array<{ rule: string; pattern: RegExp; message: string }> = [
  {
    rule: 'NO_FS_ACCESS',
    pattern: /(?:require\s*\(\s*['"`](?:node:)?fs(?:\/promises)?['"`]\s*\)|from\s+['"`](?:node:)?fs(?:\/promises)?['"`])/,
    message: 'Direct filesystem module import/require is blocked for security.',
  },
  {
    rule: 'NO_FS_MUTATION',
    pattern: /\b(?:writeFileSync|writeFile|unlinkSync|unlink|rmSync|rmdirSync|rmdir|renameSync|mkdirSync|appendFileSync|chmodSync)\s*\(/,
    message: 'Filesystem write/delete/modify calls are blocked in uploaded packages.',
  },
  {
    rule: 'NO_CHILD_PROCESS',
    pattern: /(?:require\s*\(\s*['"`](?:node:)?child_process['"`]\s*\)|from\s+['"`](?:node:)?child_process['"`]|\b(?:execSync|execFileSync|spawnSync)\s*\()/,
    message: 'Shell / child_process execution is blocked.',
  },
  {
    rule: 'NO_DYNAMIC_CODE_EXEC',
    pattern: /(?:\beval\s*\(|new\s+Function\s*\()/,
    message: 'Dynamic eval() / new Function() execution is blocked.',
  },
  {
    rule: 'NO_PROCESS_MUTATION',
    pattern: /\bprocess\.(?:exit|kill|abort|chdir|dlopen)\s*\(/,
    message: 'Process control calls are blocked.',
  },
];

const WARNING_RULES: Array<{ rule: string; pattern: RegExp; message: string }> = [
  {
    rule: 'ENV_ACCESS',
    pattern: /\bprocess\.env\b/,
    message: 'Reads process.env (blocked at runtime inside VM sandbox).',
  },
  {
    rule: 'NETWORK_FETCH',
    pattern: /\b(?:fetch|XMLHttpRequest)\s*\(/,
    message: 'Performs outbound network requests.',
  },
];

function collectFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (SCANNABLE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Scans an extracted plugin or theme directory for dangerous filesystem,
 * shell, or dynamic code execution patterns.
 */
export function scanPackageSecurity(
  directory: string,
  _kind: 'plugin' | 'theme'
): SecurityScanReport {
  const files = collectFiles(directory);
  const findings: SecurityFinding[] = [];

  for (const filePath of files) {
    const rel = relative(directory, filePath);
    const content = readFileSync(filePath, 'utf8');

    for (const rule of CRITICAL_RULES) {
      if (rule.pattern.test(content)) {
        findings.push({
          file: rel,
          severity: 'critical',
          rule: rule.rule,
          message: rule.message,
        });
      }
    }

    for (const rule of WARNING_RULES) {
      if (rule.pattern.test(content)) {
        findings.push({
          file: rel,
          severity: 'warning',
          rule: rule.rule,
          message: rule.message,
        });
      }
    }
  }

  const hasCritical = findings.some((f) => f.severity === 'critical');
  const hasWarning = findings.some((f) => f.severity === 'warning');

  return {
    status: hasCritical ? 'blocked' : hasWarning ? 'warning' : 'safe',
    scannedFiles: files.length,
    findings,
  };
}

const SAFE_SANDBOX_MODULES = new Set([
  'crypto',
  'node:crypto',
  'url',
  'node:url',
  'querystring',
  'node:querystring',
  'path',
  'node:path',
]);

/**
 * Executes a CommonJS plugin entry file inside a locked-down Node `vm` context.
 * Prevents access to `fs`, `child_process`, `os`, `net`, `process`, and `eval`.
 */
export interface SandboxedPluginHandle {
  terminate: () => void;
}

/**
 * Executes a CommonJS plugin entry file inside an isolated OS child process
 * locked down with Node's `--experimental-permission` model (`--allow-fs-read=<entryPath>`
 * only, zero fs-write, zero child_process, zero worker_threads, empty `env: {}`,
 * 64MB heap cap, and 1000ms per-call SIGKILL timeout).
 */
export async function activatePluginInWorkerSandbox(
  entryPath: string,
  pluginSlug: string,
  hooks: { on: (action: string, fn: (payload: unknown) => Promise<void>, priority?: number, slug?: string) => void },
  filters: { on: (name: string, fn: (val: unknown, ctx?: unknown) => Promise<unknown>, priority?: number, slug?: string) => void },
  mountApiRouter?: (prefix: string, router: Router) => void
): Promise<SandboxedPluginHandle> {
  const code = readFileSync(entryPath, 'utf8');

  const childBootstrap = `
    const vm = require('node:vm');
    const { createRequire } = require('node:module');

    const entryPath = process.argv[1];
    const code = Buffer.from(process.argv[2], 'base64').toString('utf8');

    const SAFE_MODULES = new Set(['crypto', 'node:crypto', 'url', 'node:url', 'querystring', 'node:querystring']);
    const hostRequire = createRequire(entryPath);
    const sandboxRequire = (specifier) => {
      if (!SAFE_MODULES.has(specifier)) {
        throw new Error('Sandbox Security Violation: module "' + specifier + '" is blocked.');
      }
      return hostRequire(specifier);
    };

    const actionHandlers = new Map();
    const filterHandlers = new Map();
    const routeHandlers = [];

    const moduleObj = { exports: {} };
    const sandbox = Object.assign(Object.create(null), {
      module: moduleObj,
      exports: moduleObj.exports,
      require: sandboxRequire,
      console: Object.freeze({
        log: (...a) => process.send({ type: 'log', level: 'log', args: a.map(String) }),
        warn: (...a) => process.send({ type: 'log', level: 'warn', args: a.map(String) }),
        error: (...a) => process.send({ type: 'log', level: 'error', args: a.map(String) }),
      }),
    });

    const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
    const script = new vm.Script('(function(exports, require, module) {\\n' + code + '\\n})', {
      filename: entryPath,
    });
    const fn = script.runInContext(context, { timeout: 1000 });
    fn(moduleObj.exports, sandboxRequire, moduleObj);

    const ctx = Object.freeze({
      hooks: Object.freeze({
        on: (action, handler) => {
          const list = actionHandlers.get(action) || [];
          list.push(handler);
          actionHandlers.set(action, list);
          process.send({ type: 'register_hook', action });
        },
      }),
      filters: Object.freeze({
        on: (name, handler) => {
          const list = filterHandlers.get(name) || [];
          list.push(handler);
          filterHandlers.set(name, list);
          process.send({ type: 'register_filter', name });
        },
      }),
      createRouter: () => {
        const routes = [];
        const registerRoute = (method, path, handler) => {
          const idx = routeHandlers.length;
          routeHandlers.push(handler);
          routes.push({ method, path, idx });
        };
        return {
          _routes: routes,
          get: (p, h) => registerRoute('get', p, h),
          post: (p, h) => registerRoute('post', p, h),
          put: (p, h) => registerRoute('put', p, h),
          patch: (p, h) => registerRoute('patch', p, h),
          delete: (p, h) => registerRoute('delete', p, h),
        };
      },
      mountApiRouter: (prefix, router) => {
        process.send({
          type: 'mount_router',
          prefix,
          routes: router && Array.isArray(router._routes) ? router._routes : [],
        });
      },
    });

    Promise.resolve()
      .then(async () => {
        if (typeof moduleObj.exports.register === 'function') {
          await moduleObj.exports.register(ctx);
        }
        process.send({ type: 'ready' });
      })
      .catch((err) => {
        process.send({ type: 'init_error', error: err && err.message ? err.message : String(err) });
      });

    process.on('message', async (msg) => {
      try {
        if (msg.type === 'emit_hook') {
          for (const h of (actionHandlers.get(msg.action) || [])) {
            await h(msg.payload);
          }
          process.send({ type: 'rpc_res', id: msg.id, result: null });
        } else if (msg.type === 'apply_filter') {
          let val = msg.value;
          for (const h of (filterHandlers.get(msg.name) || [])) {
            val = await h(val, msg.context);
          }
          process.send({ type: 'rpc_res', id: msg.id, result: val });
        } else if (msg.type === 'http_req') {
          const handler = routeHandlers[msg.idx];
          if (!handler) {
            process.send({ type: 'rpc_res', id: msg.id, result: { status: 404, body: { error: 'Not found' } } });
            return;
          }
          let sent = false;
          let statusCode = 200;
          const res = {
            status(code) { statusCode = code; return res; },
            json(data) {
              if (!sent) {
                sent = true;
                process.send({ type: 'rpc_res', id: msg.id, result: { status: statusCode, body: data } });
              }
            },
            send(data) {
              if (!sent) {
                sent = true;
                process.send({ type: 'rpc_res', id: msg.id, result: { status: statusCode, body: data } });
              }
            },
          };
          await handler(msg.req, res);
          if (!sent) {
            process.send({ type: 'rpc_res', id: msg.id, result: { status: statusCode, body: null } });
          }
        }
      } catch (err) {
        process.send({
          type: 'rpc_res',
          id: msg.id,
          error: err && err.message ? err.message : String(err),
        });
      }
    });
  `;

  return await new Promise<SandboxedPluginHandle>((resolveReady, rejectReady) => {
    const child: ChildProcess = spawn(
      process.execPath,
      [
        '--experimental-permission',
        `--allow-fs-read=${entryPath}`,
        '--max-old-space-size=64',
        '-e',
        childBootstrap,
        entryPath,
        Buffer.from(code, 'utf8').toString('base64'),
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: {},
      }
    );

    const pending = new Map<
      number,
      { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
    >();
    let nextId = 1;
    let settled = false;

    const terminateChild = () => {
      if (!child.killed) {
        child.kill('SIGKILL');
      }
    };

    const initTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        terminateChild();
        rejectReady(new Error(`Plugin '${pluginSlug}' initialization timed out (1500ms limit).`));
      }
    }, 1500);

    const callChild = (payload: Record<string, unknown>): Promise<unknown> =>
      new Promise((resolveRpc, rejectRpc) => {
        if (child.killed || child.exitCode !== null) {
          rejectRpc(new Error(`Plugin '${pluginSlug}' process is not running.`));
          return;
        }
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          terminateChild();
          rejectRpc(new Error(`Plugin '${pluginSlug}' execution timed out (1000ms) and was killed.`));
        }, 1000);
        pending.set(id, { resolve: resolveRpc, reject: rejectRpc, timer });
        child.send({ ...payload, id });
      });

    child.on('message', (msg: Record<string, unknown>) => {
      if (msg.type === 'ready') {
        if (!settled) {
          settled = true;
          clearTimeout(initTimer);
          resolveReady({ terminate: terminateChild });
        }
      } else if (msg.type === 'init_error') {
        if (!settled) {
          settled = true;
          clearTimeout(initTimer);
          terminateChild();
          rejectReady(new Error(String(msg.error ?? 'Plugin init failed')));
        }
      } else if (msg.type === 'register_hook') {
        const action = String(msg.action);
        hooks.on(
          action,
          async (payload: unknown) => {
            await callChild({ type: 'emit_hook', action, payload });
          },
          10,
          pluginSlug
        );
      } else if (msg.type === 'register_filter') {
        const name = String(msg.name);
        filters.on(
          name,
          async (value: unknown, context?: unknown) => {
            return await callChild({ type: 'apply_filter', name, value, context });
          },
          10,
          pluginSlug
        );
      } else if (msg.type === 'mount_router' && mountApiRouter) {
        const prefix = String(msg.prefix);
        const routes = (msg.routes as Array<{ method: string; path: string; idx: number }>) ?? [];
        const subRouter = Router();
        for (const r of routes) {
          const method = r.method as 'get' | 'post' | 'put' | 'patch' | 'delete';
          if (typeof subRouter[method] === 'function') {
            subRouter[method](r.path, async (req: Request, res: Response) => {
              try {
                const out = (await callChild({
                  type: 'http_req',
                  idx: r.idx,
                  req: {
                    method: req.method,
                    path: req.path,
                    query: req.query,
                    params: req.params,
                    body: req.body,
                  },
                })) as { status?: number; body?: unknown };
                res.status(out?.status ?? 200).json(out?.body ?? null);
              } catch (err) {
                res.status(500).json({
                  success: false,
                  error: {
                    code: 'PLUGIN_SANDBOX_ERROR',
                    message: err instanceof Error ? err.message : 'Plugin route failed',
                  },
                });
              }
            });
          }
        }
        mountApiRouter(prefix, subRouter);
      } else if (msg.type === 'rpc_res') {
        const entry = pending.get(Number(msg.id));
        if (entry) {
          clearTimeout(entry.timer);
          pending.delete(Number(msg.id));
          if (msg.error) entry.reject(new Error(String(msg.error)));
          else entry.resolve(msg.result);
        }
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(initTimer);
        rejectReady(err);
      }
    });

    child.on('exit', (exitCode) => {
      if (!settled) {
        settled = true;
        clearTimeout(initTimer);
        rejectReady(new Error(`Plugin '${pluginSlug}' exited prematurely with code ${exitCode}.`));
      }
    });
  });
}

export function loadSandboxedCjsPlugin(entryPath: string): Record<string, unknown> {
  const code = readFileSync(entryPath, 'utf8');
  const hostRequire = createRequire(entryPath);

  const sandboxRequire = (specifier: string): unknown => {
    if (!SAFE_SANDBOX_MODULES.has(specifier)) {
      throw new Error(
        `Sandbox Security Violation: module '${specifier}' is not permitted in third-party plugins.`
      );
    }
    return hostRequire(specifier);
  };

  const moduleObj: { exports: Record<string, unknown> } = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require: sandboxRequire,
    console: {
      log: (...args: unknown[]) => console.log('[plugin-sandbox]', ...args),
      warn: (...args: unknown[]) => console.warn('[plugin-sandbox]', ...args),
      error: (...args: unknown[]) => console.error('[plugin-sandbox]', ...args),
    },
    URL,
    URLSearchParams,
    Buffer,
    setTimeout,
    clearTimeout,
  };

  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const wrapped = `(function(exports, require, module) {\n${code}\n})`;
  const script = new vm.Script(wrapped, { filename: entryPath });
  const fn = script.runInContext(context, { timeout: 2000 }) as (
    exports: Record<string, unknown>,
    require: (id: string) => unknown,
    module: { exports: Record<string, unknown> }
  ) => void;

  fn(moduleObj.exports, sandboxRequire, moduleObj);
  return moduleObj.exports;
}
