/**
 * @module services/shared/plugin-runner.cjs
 * @description Isolated OS child-process runner for third-party plugins.
 * Launched via `child_process.fork` with Node's permission model:
 *   --permission --allow-fs-read=<pluginDir> --allow-fs-read=<runnerDir>
 *
 * Security note:
 * Node's permission model restricts filesystem reads/writes, child_process,
 * worker_threads, native addons, and (on Node >= 25) outbound network sockets
 * (--allow-net is never passed). ctx.http.fetch is always routed through the
 * host process to enforce per-host http:fetch:<host> allowlists and SSRF guards.
 */

const entryPath = process.argv[2];
if (!entryPath) {
  process.send({ type: 'init_error', error: 'Missing plugin entryPath argument.' });
  process.exit(1);
}

const actionHandlers = new Map();
const filterHandlers = new Map();
const routeHandlers = [];
const routeActions = new Map();
const pendingApiCalls = new Map();
let apiSeq = 1;

function callHostApi(method, args) {
  return new Promise((resolve, reject) => {
    const id = apiSeq++;
    pendingApiCalls.set(id, { resolve, reject });
    process.send({ type: 'api_call', id, method, args });
  });
}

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
  site: Object.freeze({
    // Needs `site:render`. handler(context) returns HTML for one public-site slot.
    render: (slot, handler) => {
      const name = 'site_slot:' + String(slot);
      const list = filterHandlers.get(name) || [];
      list.push(async (val, context) => {
        const out = await handler(context);
        return String(val || '') + (typeof out === 'string' ? out : '');
      });
      filterHandlers.set(name, list);
      if (list.length === 1) process.send({ type: 'register_slot', slot: String(slot) });
    },
  }),
  routes: Object.freeze({
    // Needs `routes:action`. handler(request) returns { status?, json } | { status?, html } | { redirect }.
    action: (name, handler) => {
      routeActions.set(String(name), handler);
      process.send({ type: 'register_route_action', name: String(name) });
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
  posts: Object.freeze({
    list: (opts) => callHostApi('posts.list', opts || {}),
    get: (idOrSlug) => callHostApi('posts.get', { idOrSlug }),
    create: (data) => callHostApi('posts.create', data || {}),
  }),
  options: Object.freeze({
    get: (key) => callHostApi('options.get', { key }),
    set: (key, value) => callHostApi('options.set', { key, value }),
    readCore: (key) => callHostApi('options.readCore', { key }),
  }),
  storage: Object.freeze({
    get: (key) => callHostApi('storage.get', { key }),
    set: (key, value) => callHostApi('storage.set', { key, value }),
  }),
  http: Object.freeze({
    fetch: (url) => callHostApi('http.fetch', { url }),
  }),
});

const describeError = (err) => (err && err.code ? err.code + ': ' : '') + (err && err.message ? err.message : String(err));

// Errors emitted asynchronously during init (e.g. ERR_ACCESS_DENIED from a blocked net.connect)
// would otherwise kill the process with no reason sent to the host.
const reportInitCrash = (err) => {
  process.send({ type: 'init_error', error: describeError(err) });
  process.exit(1);
};
process.on('uncaughtException', reportInitCrash);

(async () => {
  try {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const { createRequire } = require('node:module');
    const SAFE_MODULES = new Set(['crypto', 'node:crypto', 'url', 'node:url', 'querystring', 'node:querystring']);
    const hostRequire = createRequire(entryPath);
    const sandboxRequire = (specifier) => {
      if (!SAFE_MODULES.has(specifier)) {
        throw new Error('Sandbox Security Violation: module "' + specifier + '" is blocked.');
      }
      return hostRequire(specifier);
    };

    const code = fs.readFileSync(entryPath, 'utf8');
    const moduleObj = { exports: {} };
    const sandbox = Object.assign(Object.create(null), {
      module: moduleObj,
      exports: moduleObj.exports,
      require: sandboxRequire,
      console: Object.freeze({
        log: (...a) => console.log('[plugin]', ...a),
        warn: (...a) => console.warn('[plugin]', ...a),
        error: (...a) => console.error('[plugin]', ...a),
      }),
    });
    const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
    const script = new vm.Script('(function(exports, require, module) {\n' + code + '\n})', {
      filename: entryPath,
    });
    const fn = script.runInContext(context, { timeout: 1000 });
    fn(moduleObj.exports, sandboxRequire, moduleObj);

    const mod = moduleObj.exports;
    if (mod && typeof mod.register === 'function') {
      await mod.register(ctx);
    }
    process.send({ type: 'ready' });
    process.off('uncaughtException', reportInitCrash);
  } catch (err) {
    reportInitCrash(err);
  }
})();

process.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'api_res') {
    const entry = pendingApiCalls.get(msg.id);
    if (entry) {
      pendingApiCalls.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error));
      else entry.resolve(msg.result);
    }
    return;
  }
  try {
    if (msg.type === 'emit_hook') {
      for (const h of actionHandlers.get(msg.action) || []) {
        await h(msg.payload);
      }
      process.send({ type: 'rpc_res', id: msg.id, result: null });
    } else if (msg.type === 'apply_filter') {
      let val = msg.value;
      for (const h of filterHandlers.get(msg.name) || []) {
        val = await h(val, msg.context);
      }
      process.send({ type: 'rpc_res', id: msg.id, result: val });
    } else if (msg.type === 'run_route_action') {
      const handler = routeActions.get(msg.name);
      if (!handler) throw new Error('Unknown route action "' + msg.name + '".');
      const result = await handler(msg.request);
      process.send({ type: 'rpc_res', id: msg.id, result: result === undefined ? null : result });
    } else if (msg.type === 'http_req') {
      const handler = routeHandlers[msg.idx];
      if (!handler) {
        process.send({
          type: 'rpc_res',
          id: msg.id,
          result: { status: 404, body: { error: 'Not found' } },
        });
        return;
      }
      let sent = false;
      let statusCode = 200;
      const res = {
        status(code) {
          statusCode = code;
          return res;
        },
        json(data) {
          if (!sent) {
            sent = true;
            process.send({
              type: 'rpc_res',
              id: msg.id,
              result: { status: statusCode, body: data },
            });
          }
        },
        send(data) {
          if (!sent) {
            sent = true;
            process.send({
              type: 'rpc_res',
              id: msg.id,
              result: { status: statusCode, body: data },
            });
          }
        },
      };
      await handler(msg.req, res);
      if (!sent) {
        process.send({
          type: 'rpc_res',
          id: msg.id,
          result: { status: statusCode, body: null },
        });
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
