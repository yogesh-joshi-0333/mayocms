'use strict';
// Strict mode: stack-trace hooks (Error.prepareStackTrace) cannot reach this file's functions or `this`.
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

/** Hooks v2 priority: integer, lower runs first (like WordPress), default 10. */
const priorityOf = (opts) => {
  const p = opts && typeof opts === 'object' ? opts.priority : opts;
  return Number.isInteger(p) && p >= -1000 && p <= 1000 ? p : 10;
};
/** handlers per hook name and priority; the host gets one bridge per (name, priority). */
const addHandler = (map, name, priority, handler, type) => {
  if (typeof handler !== 'function') throw new Error('Hook handler must be a function.');
  let byPriority = map.get(name);
  if (!byPriority) map.set(name, (byPriority = new Map()));
  let list = byPriority.get(priority);
  if (!list) {
    byPriority.set(priority, (list = []));
    process.send(type === 'hook' ? { type: 'register_hook', action: name, priority } : { type: 'register_filter', name, priority });
  }
  list.push(handler);
};
const removeHandler = (map, name, handler) => {
  for (const list of (map.get(name) || new Map()).values()) {
    const i = list.indexOf(handler);
    if (i >= 0) list.splice(i, 1);
  }
};

const ctx = Object.freeze({
  hooks: Object.freeze({
    on: (action, handler, opts) => addHandler(actionHandlers, String(action), priorityOf(opts), handler, 'hook'),
    off: (action, handler) => removeHandler(actionHandlers, String(action), handler),
    // Fire one of your own hooks (declared in plugin.json "provides.actions"): "<slug>/<name>".
    emit: (name, payload) => callHostApi('hooks.emit', { name: String(name), payload: payload === undefined ? null : payload }),
  }),
  filters: Object.freeze({
    on: (name, handler, opts) => addHandler(filterHandlers, String(name), priorityOf(opts), handler, 'filter'),
    off: (name, handler) => removeHandler(filterHandlers, String(name), handler),
    // Run one of your own filters (declared in plugin.json "provides.filters"); resolves to the filtered value.
    apply: (name, value, context) => callHostApi('filters.apply', { name: String(name), value: value === undefined ? null : value, context: context === undefined ? null : context }),
  }),
  site: Object.freeze({
    // Needs `site:render`. handler(context) returns HTML for one public-site slot.
    render: (slot, handler) => {
      const name = 'site_slot:' + String(slot);
      let byPriority = filterHandlers.get(name);
      if (!byPriority) filterHandlers.set(name, (byPriority = new Map()));
      let list = byPriority.get(10);
      if (!list) byPriority.set(10, (list = []));
      list.push(async (val, context) => {
        const out = await handler(context);
        return String(val || '') + (typeof out === 'string' ? out : '');
      });
      if (list.length === 1) process.send({ type: 'register_slot', slot: String(slot) });
    },
    // Needs `site:pages`. A public page such as '/cart' or '/courses/:slug' inside the theme layout.
    // handler({ path, params, query, user }) returns { title, html, status? } or { redirect: '/path' }.
    page: (path, handler) => {
      const key = 'site_page:' + String(path);
      const byPriority = new Map();
      byPriority.set(10, [async (_val, context) => {
        const out = await handler(context || {});
        return out && typeof out === 'object' ? out : null;
      }]);
      const isNew = !filterHandlers.has(key);
      filterHandlers.set(key, byPriority);
      if (isNew) process.send({ type: 'register_page', path: String(path) });
    },
  }),
  shortcodes: Object.freeze({
    // Needs `shortcodes`. handler({ name, attrs, post }) returns HTML for a paragraph that is only
    // [name ...]; Mayo sanitises it. One handler per name; names are unique across plugins.
    add: (name, handler) => {
      const key = 'shortcode:' + String(name);
      const byPriority = new Map();
      byPriority.set(10, [async (_val, context) => {
        const out = await handler(context || {});
        return typeof out === 'string' ? out : '';
      }]);
      const isNew = !filterHandlers.has(key);
      filterHandlers.set(key, byPriority);
      if (isNew) process.send({ type: 'register_shortcode', name: String(name) });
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
    // opts.auth: 'public' (default), 'user' (signed in) or a permission such as 'settings:manage'.
    // Mayo checks it before the handler runs; req.user tells the handler who is calling.
    const registerRoute = (method, path, handler, opts) => {
      const idx = routeHandlers.length;
      routeHandlers.push(handler);
      routes.push({ method, path, idx, auth: opts && typeof opts === 'object' ? opts.auth : undefined });
    };
    return {
      _routes: routes,
      get: (p, h, o) => registerRoute('get', p, h, o),
      post: (p, h, o) => registerRoute('post', p, h, o),
      put: (p, h, o) => registerRoute('put', p, h, o),
      patch: (p, h, o) => registerRoute('patch', p, h, o),
      delete: (p, h, o) => registerRoute('delete', p, h, o),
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
  // Move a user between 'subscriber' and this plugin's own roles (permission users:roles:own).
  users: Object.freeze({
    setRole: (userId, role) => callHostApi('users.setRole', { userId, role }),
  }),
  // Permission check for req.user (super-admins pass everything), like WordPress current_user_can.
  auth: Object.freeze({
    can: (user, capability) =>
      !!user && typeof capability === 'string' && (user.roleId === 'super-admin' || (Array.isArray(user.permissions) && user.permissions.includes(capability))),
  }),
  // The plugin's own tables (plugin.json "models", permission models:own), by short model name.
  models: Object.freeze({
    list: (model, query) => callHostApi('models.list', { model, query: query || {} }),
    get: (model, id) => callHostApi('models.get', { model, id }),
    create: (model, data) => callHostApi('models.create', { model, data }),
    update: (model, id, data) => callHostApi('models.update', { model, id, data }),
    delete: (model, id) => callHostApi('models.delete', { model, id }),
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
      const prio = Number.isInteger(msg.priority) ? msg.priority : 10;
      for (const h of [...((actionHandlers.get(msg.action) || new Map()).get(prio) || [])]) {
        await h(msg.payload);
      }
      process.send({ type: 'rpc_res', id: msg.id, result: null });
    } else if (msg.type === 'apply_filter') {
      const prio = Number.isInteger(msg.priority) ? msg.priority : 10;
      let val = msg.value;
      for (const h of [...((filterHandlers.get(msg.name) || new Map()).get(prio) || [])]) {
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
