/**
 * @module services/shared/security-scanner.ts
 * @description Static security scanner for uploaded plugins & themes, plus a
 * locked-down Node.js `vm` sandbox for executing third-party plugin code without
 * filesystem, shell, or process access.
 */

import { redirectTarget } from '../plugins/plugin-forms.js';
import { escapeHtml } from '../content/tiptap-html.js';
import { getEnvConfig } from '../../config/env.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { optionalAuth } from '../../middleware/auth.js';
import { claimShortcode, shortcodeFilterName } from '../plugins/shortcodes.js';
import { SERVICE_NAME, serviceFilterName } from '../plugins/plugin-services.js';
import { THEME_DATA_NAME, themeDataFilterName, themePartFilterName } from '../plugins/theme-data.js';
import { claimPluginPage, pageFilterName } from '../plugins/plugin-pages.js';
import { allowVisitor, visitorIdFor } from '../plugins/plugin-visitor.js';
import { checkSchedule, jobFilterName, registerJobHandler, scheduleFilterName, SCHEDULE_NAME, startSchedule } from '../plugins/plugin-schedules.js';

/** Engine filter for a plugin's activate/deactivate export (called by the plugins routes). */
export const commandFilterName = (plugin: string, name: string) => `plugin_command:${plugin}:${name}`;
export const lifecycleFilterName = (plugin: string, event: 'activate' | 'deactivate' | 'migrate') => `plugin_lifecycle:${plugin}:${event}`;
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork, type ChildProcess } from 'node:child_process';
import { Router, type Request, type Response } from 'express';
import { PACKAGE_DIR } from '../../config/paths.js';
import { isSiteSlot, sanitizeSlotHtml, slotFilterName } from '../plugins/site-slots.js';
import { registerRouteAction, ROUTE_ACTION_NAME } from '../plugins/route-actions.js';
import { sendPluginFile } from '../plugins/plugin-file-answer.js';
import { parseGatewayInfo, registerPaymentGateway } from '../payments/gateway-registry.js';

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

const SCANNABLE_EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.ts', '.mts', '.cts', '.jsx', '.tsx', '.astro']);

const CRITICAL_RULES: Array<{ rule: string; pattern: RegExp; message: string }> = [
  {
    rule: 'NO_FS_ACCESS',
    pattern: /(?:\(\s*['"`](?:node:)?fs(?:\/promises)?['"`]\s*\)|(?:from|import)\s*['"`](?:node:)?fs(?:\/promises)?['"`])/,
    message: 'Direct filesystem module import/require is blocked for security.',
  },
  {
    rule: 'NO_FS_MUTATION',
    pattern: /\b(?:writeFileSync|writeFile|unlinkSync|unlink|rmSync|rmdirSync|rmdir|renameSync|mkdirSync|appendFileSync|chmodSync)\s*\(/,
    message: 'Filesystem write/delete/modify calls are blocked in uploaded packages.',
  },
  {
    rule: 'NO_CHILD_PROCESS',
    pattern: /(?:\(\s*['"`](?:node:)?child_process['"`]\s*\)|(?:from|import)\s*['"`](?:node:)?child_process['"`]|\b(?:execSync|execFileSync|spawnSync)\s*\()/,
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

/** Every scanner rule with its severity, for docs and tooling (read-only copy). */
export const SECURITY_SCAN_RULES: ReadonlyArray<{ rule: string; severity: SecurityFinding['severity']; message: string }> = [
  ...CRITICAL_RULES.map(({ rule, message }) => ({ rule, severity: 'critical' as const, message })),
  ...WARNING_RULES.map(({ rule, message }) => ({ rule, severity: 'warning' as const, message })),
];

function collectFiles(dir: string, excludeDotEntries = false): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // `plugin:pack`/`theme:pack` leave dot entries and node_modules out of the
    // ZIP, so the pre-pack check must not scan dev-only folders (.husky,
    // .github, node_modules, ...) that never ship. The installer scan keeps
    // the default: a hand-made ZIP can contain all of them and the entry can
    // import from them, so they are scanned on upload like any other file.
    if (excludeDotEntries && (entry.name.startsWith('.') || entry.name === 'node_modules')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full, excludeDotEntries));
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
  _kind: 'plugin' | 'theme',
  options: { excludeDotEntries?: boolean } = {}
): SecurityScanReport {
  const files = collectFiles(directory, options.excludeDotEntries);
  const findings: SecurityFinding[] = [];

  for (const filePath of files) {
    const rel = relative(directory, filePath);
    // `require('node:\x66s')` and `ev\u0061l(...)` run exactly like the plain
    // spellings, so decode ASCII escapes before the rules see the text.
    const content = readFileSync(filePath, 'utf8').replace(
      /\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4}))/g,
      (whole, hex, braced, uni) => {
        const code = parseInt(hex ?? braced ?? uni, 16);
        return code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : whole;
      }
    );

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
/** Hooks v2 priority from the plugin process: an integer in [-1000, 1000], default 10. */
function hookPriority(v: unknown): number {
  return Number.isInteger(v) && (v as number) >= -1000 && (v as number) <= 1000 ? (v as number) : 10;
}

/** A plugin route's `auth` option: 'public' (default), 'user', or one permission name; null if invalid. */
function routeAuth(v: unknown): string | null {
  if (v === undefined || v === null || v === 'public') return 'public';
  if (v === 'user') return 'user';
  return typeof v === 'string' && /^[a-z0-9_-]+(?::[a-z0-9_./-]+)+$/i.test(v) && !v.includes('*') ? v : null;
}

export interface SandboxedPluginHandle {
  terminate: () => Promise<void>;
  getPid: () => number | undefined;
}

export interface SandboxOptions {
  pluginDir: string;
  grantedPermissions?: string[];
  /** Services the plugin declares in plugin.json (`provides.services`). */
  services?: string[];
  /** `caller` is the web visitor whose request the plugin was handling when it made the call, if any. */
  /** `hook` is the action the plugin was handling when it made the call, if any. */
  apiHandler?: (method: string, args: Record<string, unknown>, caller?: { ip?: string; userId?: string }, hook?: string) => Promise<unknown>;
  onCrashAutoDeactivate?: (pluginSlug: string, reason: string) => void;
  onFailure?: (pluginSlug: string, kind: 'crash' | 'timeout') => void;
  crashBackoffMs?: readonly number[];
  crashWindowMs?: number;
  /** Fixed rest after 3 crashes in the window (default 15 s, doubling per round, max 5 min). */
  crashCooldownMs?: number;
  /** Called when the plugin is resting after repeated crashes; it restarts by itself. */
  onCrashCooldown?: (pluginSlug: string, restMs: number) => void;
  /** Site language for ctx.i18n (e.g. 'en', 'fr'). */
  locale?: string;
}

function resolveRunnerPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const localRunner = join(here, 'plugin-runner.cjs');
  if (existsSync(localRunner)) return localRunner;
  const distRunner = join(PACKAGE_DIR, 'dist', 'server', 'services', 'shared', 'plugin-runner.cjs');
  if (existsSync(distRunner)) return distRunner;
  return resolve(PACKAGE_DIR, 'src', 'server', 'services', 'shared', 'plugin-runner.cjs');
}

/**
 * Executes a CommonJS plugin entry file inside an isolated OS child process
 * via `child_process.fork` locked down with Node's permission model:
 *   `--permission --allow-fs-read=<pluginDir> --allow-fs-read=<runnerDir>`
 * (falls back to `--experimental-permission` on Node < 22).
 * `--allow-net` is NEVER passed for any plugin; all outbound HTTP goes through
 * host-side `ctx.http.fetch` with `http:fetch:<host>` allowlist and SSRF guards.
 * No fs-write, no child_process, no worker_threads, empty `env: {}`, 64MB heap cap.
 * Supervises unexpected crashes with backoff (0.5s, 1s, 2s) and auto-deactivates
 * after 3 crashes within 60s.
 */
/** `res.redirect()` from a plugin route. */
function sendPluginRedirect(res: Response, url: unknown, startedCheckouts: ReadonlySet<string>): void {
  const target = redirectTarget(url, getEnvConfig().STRIPE_CHECKOUT_HOST, startedCheckouts);
  if (!target) throw new Error('A plugin may only redirect to a page of this site or to a checkout it started.');
  if (target.kind === 'local') {
    res.redirect(303, target.url);
    return;
  }
  // The CSP keeps form submissions on this site, so leaving for the checkout is a page that moves on.
  const href = escapeHtml(target.url);
  res
    .status(200)
    .type('text/html; charset=utf-8')
    .set('Cache-Control', 'no-store')
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${href}"><title>Continue to payment</title></head><body><p><a href="${href}">Continue to payment</a></p></body></html>`);
}

export async function activatePluginInWorkerSandbox(
  entryPath: string,
  pluginSlug: string,
  hooks: {
    on: (action: string, fn: (payload: unknown) => Promise<void>, priority?: number, slug?: string) => void;
    removeByPlugin?: (slug: string) => void;
  },
  filters: {
    on: (name: string, fn: (val: unknown, ctx?: unknown) => Promise<unknown>, priority?: number, slug?: string) => void;
  },
  mountApiRouter?: (prefix: string, router: Router) => void,
  options?: SandboxOptions
): Promise<SandboxedPluginHandle> {
  const runnerPath = resolveRunnerPath();
  const runnerDir = dirname(runnerPath);
  const pluginDir = resolve(options?.pluginDir ?? dirname(entryPath));
  const backoffSchedule = options?.crashBackoffMs ?? [500, 1000, 2000];
  const crashWindowMs = options?.crashWindowMs ?? 60_000;
  const grantedSet = new Set(options?.grantedPermissions ?? []);

  const denyPerm = (perm: string): Error =>
    new Error(`Plugin "${pluginSlug}" lacks permission "${perm}".`);

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const permissionFlag = nodeMajor >= 22 ? '--permission' : '--experimental-permission';

  let currentChild: ChildProcess | null = null;
  let intentionallyStopped = false;
  const crashTimestamps: number[] = [];
  let cooldownRounds = 0;
  let lastCrashAt = 0;

  // Shared by every (re)spawned child: hooks and actions registered by the first child call the
  // current one, so its replies must land in the same table.
  interface PendingCall {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    caller?: { ip?: string; userId?: string };
    hook?: string;
    /** Slow host calls (payments, mail, HTTP, hooks) this request is waiting on. */
    waiting: number;
    /** What is left of the plugin's own 1 s, and when the current stretch of it began. */
    budget: number;
    since: number;
    /** Hard limit for the whole request, however many host calls it makes. */
    deadline: number;
    arm: (ms: number) => void;
  }
  const pending = new Map<number, PendingCall>();
  // Addresses of checkouts this plugin started, oldest first: the only outside pages besides the built-in providers' it may send a buyer to.
  const startedCheckouts = new Set<string>();
  /** When the plugin last answered anything: a queued request is only "hung" if nothing gets done. */
  let lastReply = 0;
  /** However busy the plugin is, one request may not take longer than this. */
  const QUEUE_LIMIT_MS = 10_000;
  let nextId = 1;

  const spawnSupervisedChild = (isRestart: boolean): Promise<void> =>
    new Promise<void>((resolveReady, rejectReady) => {
      const execArgv = [
        permissionFlag,
        `--allow-fs-read=${pluginDir}`,
        `--allow-fs-read=${runnerDir}`,
        '--max-old-space-size=64',
        // Objects handed into the vm sandbox belong to the runner's realm, so `x.constructor.constructor`
        // reaches the runner's Function. Forbidding code generation from strings in the whole process
        // means that Function (and eval) cannot compile anything there either.
        '--disallow-code-generation-from-strings',
      ];
      const child = fork(runnerPath, [entryPath, options?.locale ?? 'en'], {
        execArgv,
        env: {},
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      currentChild = child;

      let settled = false;

      const initTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          options?.onFailure?.(pluginSlug, 'timeout');
          if (!child.killed) child.kill('SIGKILL');
          rejectReady(new Error(`Plugin '${pluginSlug}' initialization timed out (5000ms limit).`));
        }
      }, 5000); // generous: a cold node --permission start can take >1.5s on a loaded or 1-CPU host

      const callChild = (payload: Record<string, unknown>, caller?: { ip?: string; userId?: string }): Promise<unknown> =>
        new Promise((resolveRpc, rejectRpc) => {
          const active = currentChild;
          if (!active || active.killed || active.exitCode !== null) {
            rejectRpc(new Error(`Plugin '${pluginSlug}' process is not running.`));
            return;
          }
          const id = nextId++;
          const sentAt = Date.now();
          const kill = (ms: number) => () => {
            // The plugin takes one request at a time. While it keeps answering others it is busy, not
            // stuck, so this one keeps waiting its turn.
            const quiet = Date.now() - lastReply;
            const current = pending.get(id);
            if (current && quiet < ms && Date.now() - sentAt < Math.max(QUEUE_LIMIT_MS, own) && Date.now() < current.deadline) {
              current.timer = setTimeout(kill(ms), ms - quiet);
              return;
            }
            pending.delete(id);
            options?.onFailure?.(pluginSlug, 'timeout');
            if (!active.killed) active.kill('SIGKILL');
            rejectRpc(new Error(`Plugin '${pluginSlug}' execution timed out (${ms}ms) and was killed.`));
          };
          // activate() may have data to upgrade, so it gets longer than a request from a visitor.
          const own = String(payload.name ?? '').startsWith('lifecycle:') ? 30_000 : 1000;
          // The plugin's own code gets 1 s. While it waits for a slow host call the clock is replaced
          // (see api_call), never beyond the overall deadline.
          const entry: PendingCall = {
            resolve: resolveRpc,
            reject: rejectRpc,
            timer: setTimeout(kill(own), own),
            caller,
            hook: payload.type === 'emit_hook' ? String(payload.action) : undefined,
            waiting: 0,
            budget: own,
            since: Date.now(),
            deadline: Date.now() + 45_000,
            arm: (ms) => {
              clearTimeout(entry.timer);
              const wait = Math.max(1, Math.min(ms, entry.deadline - Date.now()));
              entry.timer = setTimeout(kill(ms), wait);
            },
          };
          pending.set(id, entry);
          active.send({ ...payload, id });
        });

      child.on('message', (msg: Record<string, unknown>) => {
        if (msg.type === 'ready') {
          if (!settled) {
            settled = true;
            clearTimeout(initTimer);
            resolveReady();
          }
        } else if (msg.type === 'init_error') {
          if (!settled) {
            settled = true;
            clearTimeout(initTimer);
            if (!child.killed) child.kill('SIGKILL');
            rejectReady(new Error(String(msg.error ?? 'Plugin init failed')));
          }
        } else if (msg.type === 'register_hook' && !isRestart) {
          const action = String(msg.action);
          if (!grantedSet.has(`hooks:${action}`)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(denyPerm(`hooks:${action}`));
            }
            return;
          }
          const priority = hookPriority(msg.priority);
          hooks.on(
            action,
            async (payload: unknown) => {
              await callChild({ type: 'emit_hook', action, payload, priority });
            },
            priority,
            pluginSlug
          );
        } else if (msg.type === 'register_filter' && !isRestart) {
          const name = String(msg.name);
          if (!grantedSet.has(`hooks:${name}`)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(denyPerm(`hooks:${name}`));
            }
            return;
          }
          const priority = hookPriority(msg.priority);
          filters.on(
            name,
            async (value: unknown, context?: unknown) => {
              return await callChild({ type: 'apply_filter', name, value, context, priority });
            },
            priority,
            pluginSlug
          );
        } else if (msg.type === 'register_slot' && !isRestart) {
          const slot = msg.slot;
          if (!grantedSet.has('site:render') || !isSiteSlot(slot)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(isSiteSlot(slot) ? denyPerm('site:render') : new Error(`Unknown site slot "${String(slot)}".`));
            }
            return;
          }
          const name = slotFilterName(slot);
          filters.on(
            name,
            async (value: unknown, context?: unknown) => {
              // Sanitised per plugin, then appended to what earlier plugins rendered.
              const out = await callChild({ type: 'apply_filter', name, value: '', context });
              return String(value ?? '') + sanitizeSlotHtml(slot, out, context);
            },
            10,
            pluginSlug
          );
        } else if (msg.type === 'register_schedule' && !isRestart) {
          const scName = String(msg.name);
          const problem = grantedSet.has('schedules') ? checkSchedule(pluginSlug, scName, msg.every) : null;
          if (!grantedSet.has('schedules') || problem) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(problem ? new Error(`Plugin "${pluginSlug}": ${problem}`) : denyPerm('schedules'));
            }
            return;
          }
          const key = `schedule:${scName}`;
          filters.on(
            scheduleFilterName(pluginSlug, scName),
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name: key, value: null, context, priority: 10 }),
            10,
            pluginSlug
          );
          void startSchedule(pluginSlug, scName, String(msg.every));
        } else if (msg.type === 'register_job' && !isRestart) {
          const jobName = String(msg.name);
          if (!grantedSet.has('schedules') || !SCHEDULE_NAME.test(jobName)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(grantedSet.has('schedules') ? new Error(`Plugin "${pluginSlug}": invalid job name "${jobName}".`) : denyPerm('schedules'));
            }
            return;
          }
          filters.on(
            jobFilterName(pluginSlug, jobName),
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name: `job:${jobName}`, value: null, context, priority: 10 }),
            10,
            pluginSlug
          );
          registerJobHandler(pluginSlug, jobName);
        } else if (msg.type === 'register_command' && !isRestart) {
          const cmd = String(msg.name);
          if (!grantedSet.has('cli:commands') || !/^[a-z][a-z0-9_-]{0,31}$/.test(cmd)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(grantedSet.has('cli:commands') ? new Error(`Plugin "${pluginSlug}": invalid command name "${cmd}".`) : denyPerm('cli:commands'));
            }
            return;
          }
          filters.on(
            commandFilterName(pluginSlug, cmd),
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name: `command:${cmd}`, value: null, context, priority: 10 }),
            10,
            pluginSlug
          );
        } else if (msg.type === 'register_lifecycle' && !isRestart) {
          const ev = msg.event === 'deactivate' || msg.event === 'migrate' ? msg.event : 'activate';
          filters.on(
            lifecycleFilterName(pluginSlug, ev),
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name: `lifecycle:${ev}`, value: null, context, priority: 10 }),
            10,
            pluginSlug
          );
        } else if (msg.type === 'register_page' && !isRestart) {
          const pagePath = String(msg.path);
          const problem = grantedSet.has('site:pages') ? claimPluginPage(pagePath, pluginSlug) : null;
          if (!grantedSet.has('site:pages') || problem) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(problem ? new Error(`Plugin "${pluginSlug}": ${problem}`) : denyPerm('site:pages'));
            }
            return;
          }
          // Only once the registration is accepted: a refused activation must
          // not leave visitor recognition switched on for this plugin.
          if (grantedSet.has('site:session')) allowVisitor(pluginSlug);
          const name = pageFilterName(pagePath);
          filters.on(
            name,
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name, value: null, context, priority: 10 }),
            10,
            pluginSlug
          );
        } else if (msg.type === 'register_theme_data' && !isRestart) {
          const dataName = String(msg.name);
          const kind = msg.kind === 'part' ? 'part' : 'data';
          if (!grantedSet.has('site:data') || !THEME_DATA_NAME.test(dataName)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(grantedSet.has('site:data') ? new Error(`Plugin "${pluginSlug}": invalid theme ${kind} name "${dataName}".`) : denyPerm('site:data'));
            }
            return;
          }
          const hostName = kind === 'part' ? themePartFilterName(pluginSlug, dataName) : themeDataFilterName(pluginSlug, dataName);
          filters.on(
            hostName,
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name: `theme_${kind}:${dataName}`, value: null, context, priority: 10 }),
            10,
            pluginSlug
          );
        } else if (msg.type === 'register_service' && !isRestart) {
          const service = String(msg.name);
          if (!SERVICE_NAME.test(service) || !options?.services?.includes(service)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(new Error(`Plugin "${pluginSlug}": declare the service "${service}" in plugin.json "provides.services".`));
            }
            return;
          }
          filters.on(
            serviceFilterName(pluginSlug, service),
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name: `service:${service}`, value: null, context, priority: 10 }),
            10,
            pluginSlug
          );
        } else if (msg.type === 'register_shortcode' && !isRestart) {
          const scName = String(msg.name);
          const problem = grantedSet.has('shortcodes') ? claimShortcode(scName, pluginSlug) : null;
          if (!grantedSet.has('shortcodes') || problem) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(problem ? new Error(`Plugin "${pluginSlug}": ${problem}`) : denyPerm('shortcodes'));
            }
            return;
          }
          const name = shortcodeFilterName(scName);
          filters.on(
            name,
            async (_value: unknown, context?: unknown) => callChild({ type: 'apply_filter', name, value: '', context, priority: 10 }),
            10,
            pluginSlug
          );
        } else if (msg.type === 'register_payment_gateway' && !isRestart) {
          const info = grantedSet.has('payments:gateway') ? parseGatewayInfo(msg.gateway) : null;
          const problem = !grantedSet.has('payments:gateway')
            ? denyPerm('payments:gateway')
            : typeof info === 'string'
              ? new Error(`Plugin "${pluginSlug}": ${info}`)
              : null;
          const taken = !problem && info && typeof info !== 'string'
            ? registerPaymentGateway(pluginSlug, info, async (operation, payload) => {
                try {
                  return await callChild({ type: 'run_payment_gateway', gateway: info.id, operation, payload });
                } catch (err) {
                  if ((err as { pluginThrew?: boolean }).pluginThrew) options?.onFailure?.(pluginSlug, 'crash');
                  throw err;
                }
              })
            : null;
          const failure = problem ?? (taken ? new Error(`Plugin "${pluginSlug}": ${taken}`) : null);
          if (failure) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(failure);
            }
            return;
          }
        } else if (msg.type === 'register_route_action' && !isRestart) {
          const name = String(msg.name);
          if (!grantedSet.has('routes:action') || !ROUTE_ACTION_NAME.test(name)) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(grantedSet.has('routes:action') ? new Error(`Invalid route action name "${name}".`) : denyPerm('routes:action'));
            }
            return;
          }
          registerRouteAction(pluginSlug, name, async (request) => {
            try {
              return await callChild({ type: 'run_route_action', name, request });
            } catch (err) {
              // Timeouts and crashes are already counted by callChild / the exit handler; a thrown error counts too.
              if ((err as { pluginThrew?: boolean }).pluginThrew) options?.onFailure?.(pluginSlug, 'crash');
              throw err;
            }
          });
        } else if (msg.type === 'mount_router' && mountApiRouter && !isRestart) {
          if (!grantedSet.has('rest:register')) {
            if (!settled) {
              settled = true;
              clearTimeout(initTimer);
              if (!child.killed) child.kill('SIGKILL');
              rejectReady(denyPerm('rest:register'));
            }
            return;
          }
          const prefix = String(msg.prefix);
          const routes = (msg.routes as Array<{ method: string; path: string; idx: number; auth?: unknown }>) ?? [];
          const subRouter = Router();
          // Who is calling (session cookie or application password); never rejects by itself.
          subRouter.use(optionalAuth());
          for (const r of routes) {
            // Only these five methods: a plugin can hand over its own list of routes, and other Router methods
            // (`use`, `all`, `param`, ...) would mount something else.
            if (!['get', 'post', 'put', 'patch', 'delete'].includes(r.method)) {
              if (!settled) {
                settled = true;
                clearTimeout(initTimer);
                if (!child.killed) child.kill('SIGKILL');
                rejectReady(new Error(`Plugin "${pluginSlug}" route ${String(r.method).toUpperCase()} ${r.path}: unknown method.`));
              }
              return;
            }
            const method = r.method as 'get' | 'post' | 'put' | 'patch' | 'delete';
            // Route protection declared by the plugin (like WordPress's permission_callback), enforced
            // here before any plugin code runs: 'public' (default), 'user' (signed in) or a permission.
            const auth = routeAuth(r.auth);
            if (auth === null) {
              if (!settled) {
                settled = true;
                clearTimeout(initTimer);
                if (!child.killed) child.kill('SIGKILL');
                rejectReady(new Error(`Plugin "${pluginSlug}" route ${r.method.toUpperCase()} ${r.path}: invalid auth option.`));
              }
              return;
            }
            // R-03: a route that changes data must say who may call it. `{ auth: 'public' }` is fine
            // (a signup form), but forgetting the option must not silently open the route to everyone.
            if (method !== 'get' && (r.auth === undefined || r.auth === null)) {
              if (!settled) {
                settled = true;
                clearTimeout(initTimer);
                if (!child.killed) child.kill('SIGKILL');
                rejectReady(new Error(`Plugin "${pluginSlug}" route ${r.method.toUpperCase()} ${r.path}: write routes need an explicit auth option ({ auth: 'public' | 'user' | '<permission>' }).`));
              }
              return;
            }
            if (typeof subRouter[method] === 'function') {
              subRouter[method](r.path, async (req: Request, res: Response) => {
                const user = req.userSession?.user ?? null;
                if (auth !== 'public') {
                  if (!user) {
                    res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Sign in first.', httpStatus: 401 } });
                    return;
                  }
                  if (auth !== 'user' && user.roleId !== 'super-admin' && !user.permissions.includes(auth)) {
                    res.status(403).json({ success: false, error: { code: 'AUTH_FORBIDDEN', message: `Insufficient permissions. Required: ${auth}`, httpStatus: 403 } });
                    return;
                  }
                }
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
                      // Who is calling: never the session id, cookies, tokens or the password hash.
                      visitor: visitorIdFor(pluginSlug, req.headers.cookie),
                      user: user
                        ? { id: user.id, username: user.username, displayName: user.displayName ?? user.username, roleId: user.roleId, permissions: [...user.permissions] }
                        : null,
                    },
                  }, { ip: req.ip, userId: user?.id })) as { status?: number; body?: unknown; redirect?: unknown; file?: unknown };
                  if (out && 'file' in out) {
                    sendPluginFile(res, out.status, out.file);
                    return;
                  }
                  if (out && 'redirect' in out) {
                    sendPluginRedirect(res, out.redirect, startedCheckouts);
                    return;
                  }
                  res.status(out?.status ?? 200).json(out?.body ?? null);
                } catch (err) {
                  const down = err instanceof Error && /not running|exited unexpectedly|timed out/.test(err.message);
                  res.status(down ? 503 : 500).json({
                    success: false,
                    error: {
                      code: down ? 'PLUGIN_UNAVAILABLE' : 'PLUGIN_SANDBOX_ERROR',
                      message: err instanceof Error ? err.message : 'Plugin route failed',
                    },
                  });
                }
              });
            }
          }
          // Only once every route validated: a refused mount must not leave
          // visitor recognition switched on for this plugin.
          if (grantedSet.has('site:session')) allowVisitor(pluginSlug);
          mountApiRouter(prefix, subRouter);
        } else if (msg.type === 'api_call') {
          const apiId = Number(msg.id);
          const method = String(msg.method ?? '');
          const args = (msg.args ?? {}) as Record<string, unknown>;
          // Waiting on Stripe, SMTP or a remote server is not the plugin hanging: extend its clock.
          // hooks.emit and filters.apply run other listeners, which may themselves wait on such calls.
          const slow = method.startsWith('payments.') || method === 'mail.send' || method === 'http.fetch' || method === 'hooks.emit' || method === 'filters.apply' || method === 'services.call';
          const parent = pending.get(Number(msg.parent));
          if (parent && slow && parent.waiting++ === 0) {
            parent.budget = Math.max(100, parent.budget - (Date.now() - parent.since));
            parent.arm(30_000);
          }
          Promise.resolve()
            .then(async () => {
              if (!options?.apiHandler) {
                throw new Error('Core plugin API handler not configured.');
              }
              return await options.apiHandler(method, args, parent?.caller, parent?.hook);
            })
            .finally(() => {
              // Only what is left of the plugin's own time: many quick calls cannot add up to more.
              if (parent && slow && --parent.waiting === 0 && pending.has(Number(msg.parent))) {
                parent.since = Date.now();
                parent.arm(parent.budget);
              }
            })
            .then((result) => {
              if (method === 'payments.checkout') {
                startedCheckouts.add(String((result as { url?: unknown } | null)?.url));
                if (startedCheckouts.size > 1000) startedCheckouts.delete([...startedCheckouts][0]!);
              }
              child.send({ type: 'api_res', id: apiId, result });
            })
            .catch((err) =>
              child.send({
                type: 'api_res',
                id: apiId,
                error: err instanceof Error ? err.message : String(err),
              })
            );
        } else if (msg.type === 'rpc_res') {
          const entry = pending.get(Number(msg.id));
          if (entry) {
            lastReply = Date.now();
            clearTimeout(entry.timer);
            pending.delete(Number(msg.id));
            if (msg.error) entry.reject(Object.assign(new Error(String(msg.error)), { pluginThrew: true }));
            else entry.resolve(msg.result);
          }
        }
      });

      // One crash per child, however it is reported ('error', 'exit' or both).
      let crashHandled = false;
      const restartFailed = () => {
        if (!isRestart || intentionallyStopped || crashHandled) return;
        crashHandled = true;
        handleCrash();
      };

      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(initTimer);
          rejectReady(err);
          // A restart that never came up is a crash too: otherwise the plugin stays off but shows as active.
          restartFailed();
        }
      });

      child.on('exit', (exitCode, signal) => {
        for (const [id, entry] of pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`Plugin '${pluginSlug}' exited unexpectedly (${exitCode ?? signal}).`));
          pending.delete(id);
        }

        if (!settled) {
          settled = true;
          clearTimeout(initTimer);
          rejectReady(new Error(`Plugin '${pluginSlug}' exited prematurely with code ${exitCode}.`));
          restartFailed();
          return;
        }

        if (intentionallyStopped || crashHandled) return;
        crashHandled = true;
        handleCrash();
      });
    });

  // Crash supervision: track crashes in 60s window, restart with backoff, auto-deactivate after 3 crashes
  function handleCrash(): void {
    const now = Date.now();
    options?.onFailure?.(pluginSlug, 'crash');
    if (now - lastCrashAt > 600_000) cooldownRounds = 0; // a quiet 10 minutes: start the rests over
    lastCrashAt = now;
    crashTimestamps.push(now);
    while (crashTimestamps.length > 0 && now - crashTimestamps[0]! > crashWindowMs) {
      crashTimestamps.shift();
    }

    if (crashTimestamps.length >= 3) {
      // Never switch off for good: a loaded host makes healthy plugins time out too. Rest, then try again,
      // resting longer each round (15 s up to 5 min). Calls meanwhile fail fast ("not running" -> 503).
      crashTimestamps.length = 0;
      cooldownRounds += 1;
      const rest = Math.min(options?.crashCooldownMs ?? 15_000 * 2 ** (cooldownRounds - 1), 300_000);
      options?.onCrashCooldown?.(pluginSlug, rest);
      setTimeout(() => {
        if (!intentionallyStopped) {
          void spawnSupervisedChild(true).catch(() => {
            // The exit/error handler of that child counts the failure and escalates.
          });
        }
      }, rest);
      return;
    }

    const backoff = backoffSchedule[Math.min(crashTimestamps.length - 1, backoffSchedule.length - 1)] ?? 2000;
    setTimeout(() => {
      if (!intentionallyStopped) {
        void spawnSupervisedChild(true).catch(() => {
          // The exit/error handler of that child counts the failure and escalates.
        });
      }
    }, backoff);
  }

  await spawnSupervisedChild(false);

  return {
    getPid: () => currentChild?.pid,
    terminate: async () => {
      intentionallyStopped = true;
      const child = currentChild;
      if (!child || child.exitCode !== null || child.killed) return;
      await new Promise<void>((resolveStop) => {
        const forceTimer = setTimeout(() => {
          if (child.exitCode === null && !child.killed) {
            child.kill('SIGKILL');
          }
          resolveStop();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(forceTimer);
          resolveStop();
        });
        child.kill('SIGTERM');
      });
    },
  };
}
