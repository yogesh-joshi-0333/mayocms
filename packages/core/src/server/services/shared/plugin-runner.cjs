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
 * worker_threads, native addons, and (on Node >= 25) network sockets
 * (--allow-net is never passed). Node 24 has no network permission, so there
 * lockNetwork() below takes the socket functions away instead. ctx.http.fetch is always routed through the
 * host process to enforce per-host http:fetch:<host> allowlists and SSRF guards.
 */

// The vm sandbox is not a hard boundary: plugin code can reach this process's own `process` through the
// objects it is handed. So nothing that acts on other processes is left on it. These are set before any
// plugin code loads, and cannot be restored or deleted afterwards.
{
  const os = require('node:os');
  const deny = () => {
    throw new Error('Sandbox Security Violation: this is not available to plugins.');
  };
  const lock = (target, name) => Object.defineProperty(target, name, { value: deny, writable: false, configurable: false, enumerable: false });
  // Signals and debuggers (another Mayo, a database, anything of the same user), identity and raw bindings.
  for (const name of ['kill', '_kill', '_debugProcess', '_debugEnd', 'abort', 'binding', '_linkedBinding', 'dlopen', 'chdir', 'umask', 'setuid', 'seteuid', 'setgid', 'setegid', 'setgroups', 'initgroups']) {
    lock(process, name);
  }
  lock(os, 'setPriority');
}

// Node 24's permission model does not cover the network. Every socket and DNS query goes through these few native
// methods, so they are replaced on their shared prototypes; process.binding, the way to fresh ones, is locked above.
// If one is missing this throws, and the plugin does not start.
function lockNetwork() {
  const net = require('node:net');
  const dgram = require('node:dgram');
  const dns = require('node:dns');
  const denied = [...require('node:util').getSystemErrorMap()].find(([, [name]]) => name === 'EACCES')[0];
  const lock = (target, names, value) => {
    for (const name of names) {
      if (typeof target[name] !== 'function') throw new Error(`Cannot lock the network for plugins on Node ${process.version} (${name}).`);
      Object.defineProperty(target, name, { value, writable: false, configurable: false });
    }
  };
  const refuse = () => denied;
  const lockHandle = (handle, names) => {
    if (!handle || typeof handle !== 'object') throw new Error(`Cannot lock the network for plugins on Node ${process.version}.`);
    let proto = Object.getPrototypeOf(handle);
    while (proto && !Object.hasOwn(proto, names[0])) proto = Object.getPrototypeOf(proto);
    lock(proto ?? {}, names, refuse);
    if (typeof handle.close === 'function') handle.close();
  };
  // "open" stays: it only wraps a descriptor this process already has (its own stdout).
  lockHandle(net._createServerHandle('127.0.0.1', 0, 4), ['connect', 'connect6', 'bind', 'bind6', 'listen']);
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\mayo-plugin-${process.pid}` : `\0mayo-plugin-${process.pid}`;
  lockHandle(net._createServerHandle(pipe, -1, -1), ['connect', 'bind', 'listen']);
  lockHandle(dgram._createSocketHandle(null, null, 'udp4'), ['connect', 'connect6', 'bind', 'bind6', 'send', 'send6']);
  const resolver = new dns.Resolver()._handle;
  const queries = [];
  for (let p = resolver; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    queries.push(...Object.getOwnPropertyNames(p).filter((n) => /^query|^getHostByAddr$/.test(n)));
  }
  lockHandle(resolver, ['queryA', ...queries.filter((n) => n !== 'queryA')]);
  const deny = () => {
    throw new Error('Sandbox Security Violation: this is not available to plugins.');
  };
  lock(dns, ['lookup', 'lookupService'], deny);
  lock(dns.promises, ['lookup', 'lookupService'], deny);
}

// Every message to the host goes out as an object without a prototype and with no `toJSON`. Plugin code can reach this
// realm's Object.prototype through objects handed to it, and a `toJSON` put there would otherwise rewrite any message.
const { assign: assignProps, create: createObject } = Object; // kept now: plugin code could replace Object.assign later
const send = (message) => process.send(assignProps(createObject(null), message, { toJSON: undefined }));

const entryPath = process.argv[2];
// Site language (set by Mayo) for ctx.i18n.
const siteLocale = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(process.argv[3] || '') ? process.argv[3] : 'en';
if (!entryPath) {
  send({ type: 'init_error', error: 'Missing plugin entryPath argument.' });
  process.exit(1);
}

if (!process.allowedNodeEnvironmentFlags.has('--allow-net')) {
  try {
    lockNetwork();
  } catch (err) {
    send({ type: 'init_error', error: err.message });
    process.exit(1);
  }
}

const actionHandlers = new Map();
const filterHandlers = new Map();
const routeHandlers = [];
const routeActions = new Map();
const paymentGateways = new Map();
const pendingApiCalls = new Map();
// Which host request the running plugin code belongs to (follows awaits).
const { AsyncLocalStorage } = require('node:async_hooks');
const requestScope = new AsyncLocalStorage();
let apiSeq = 1;

function callHostApi(method, args) {
  return new Promise((resolve, reject) => {
    const id = apiSeq++;
    pendingApiCalls.set(id, { resolve, reject });
    // "parent" is the host request being handled, kept by the runner (plugin code cannot set it).
    send({ type: 'api_call', id, method, args, parent: requestScope.getStore() });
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
    send(type === 'hook' ? { type: 'register_hook', action: name, priority } : { type: 'register_filter', name, priority });
  }
  list.push(handler);
};
const removeHandler = (map, name, handler) => {
  for (const list of (map.get(name) || new Map()).values()) {
    const i = list.indexOf(handler);
    if (i >= 0) list.splice(i, 1);
  }
};

const messages = Object.create(null);
function setBridge(key, fn) {
  const byPriority = new Map();
  byPriority.set(10, [fn]);
  filterHandlers.set(key, byPriority);
}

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
  services: Object.freeze({
    // Answer other plugins: handler({ query, plugin }) returns plain data. Declare the name in plugin.json
    // "provides.services". Check the query like any input; `plugin` is the slug of the plugin that asks.
    provide: (name, handler) => {
      setBridge('service:' + String(name), async (_v, c) => {
        const out = await handler(c || { query: {} });
        return out === undefined ? null : out;
      });
      send({ type: 'register_service', name: String(name) });
    },
    // Needs `services:<plugin>/<name>`. Resolves to the answer, or null when that plugin is off or failed.
    call: (name, query) => callHostApi('services.call', { name: String(name), query: query || {} }),
  }),
  site: Object.freeze({
    // Needs `site:render`. handler(context) returns HTML for one public-site slot.
    render: (slot, handler) => {
      const name = 'site_slot:' + String(slot);
      let byPriority = filterHandlers.get(name);
      if (!byPriority) filterHandlers.set(name, (byPriority = new Map()));
      let list = byPriority.get(10);
      if (!list) byPriority.set(10, (list = []));
      // A handler may answer { consentBanner: {...} } (body:start / body:end): Mayo builds that banner itself.
      list.push(async (val, context) => {
        const out = await handler(context);
        const prev = val && typeof val === 'object' ? val : { html: String(val || '') };
        const banner = prev.consentBanner || (out && typeof out === 'object' && out.consentBanner && typeof out.consentBanner === 'object' ? out.consentBanner : null);
        const html = prev.html + (typeof out === 'string' ? out : '');
        return banner ? { html, consentBanner: banner } : html;
      });
      if (list.length === 1) send({ type: 'register_slot', slot: String(slot) });
    },
    // Needs `site:data`. Read-only JSON for themes: getPluginData('<your-slug>', name, query).
    // handler({ query }) returns plain data (max 256 KB); return null when there is nothing.
    data: (name, handler) => {
      setBridge('theme_data:' + String(name), async (_v, c) => {
        const out = await handler(c || { query: {} });
        return out === undefined ? null : out;
      });
      send({ type: 'register_theme_data', kind: 'data', name: String(name) });
    },
    // Needs `site:data`. An HTML part for themes: getPluginPart('<your-slug>', name, args). Sanitised.
    part: (name, handler) => {
      setBridge('theme_part:' + String(name), async (_v, c) => {
        const out = await handler(c || { query: {} });
        return typeof out === 'string' ? out : '';
      });
      send({ type: 'register_theme_data', kind: 'part', name: String(name) });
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
      if (isNew) send({ type: 'register_page', path: String(path) });
    },
  }),
  // A bridge handler the host calls by name (schedules, lifecycle); one handler per key.
  // (defined below as setBridge)
  schedules: Object.freeze({
    // Needs `schedules`. Runs handler({ name, scheduledAt }) every '5m' | '15m' | '30m' | '1h' | '6h' | '12h' | '1d' | '1w'.
    every: (name, every, handler) => {
      setBridge('schedule:' + String(name), async (_v, c) => { await handler(c || {}); return true; });
      send({ type: 'register_schedule', name: String(name), every: String(every) });
    },
    // Needs `schedules`. One-off jobs: on(name, handler) handles them; handler({ id, name, data, attempt, runAt }).
    // A handler that throws is retried later (5, 10, 20, 40 minutes; 5 tries in all).
    on: (name, handler) => {
      if (typeof handler !== 'function') throw new Error('Job handler must be a function.');
      setBridge('job:' + String(name), async (_v, c) => { await handler(c || {}); return true; });
      send({ type: 'register_job', name: String(name) });
    },
    // Queues one run of the `name` handler at `when` (Date, ISO string or ms timestamp; at most a year
    // ahead) with `data` (JSON, up to 8 KB). Resolves to { id, runAt }; survives restarts.
    at: (name, when, data) => callHostApi('schedules.at', { name: String(name), when: when instanceof Date ? when.toISOString() : when, data: data === undefined ? null : data }),
    cancel: (id) => callHostApi('schedules.cancel', { id: String(id) }),
  }),
  payments: Object.freeze({
    // Needs `payments:checkout`. Starts a Stripe Checkout: resolves to { orderId, url }; send the visitor to url.
    // Amounts are whole numbers in the currency's smallest unit (cents). Never trust a success page: wait for
    // the payment_succeeded hook (permission hooks:payment_succeeded).
    checkout: (input) => callHostApi('payments.checkout', { input }),
    // Your own orders only (no email, no provider ids).
    listProviders: () => callHostApi('payments.listProviders', {}),
    listGateways: () => callHostApi('payments.listGateways', {}),
    listCurrencies: () => callHostApi('payments.listCurrencies', {}),
    // Needs `payments:checkout`. The number of one of your documents in your own sequence (name: a-z, 0-9, _ -, max 32).
    // The same key always gets the same number, so you can retry after a failure without losing a number.
    numberFor: (name, key) => callHostApi('payments.numberFor', { name, key }),
    getOrder: (id) => callHostApi('payments.getOrder', { id }),
    // Needs `payments:refund`. Refund (all, or amount) or cancel the subscription of one of your orders.
    refund: (id, amount) => callHostApi('payments.refund', { id, amount }),
    cancelSubscription: (id) => callHostApi('payments.cancelSubscription', { id }),
    // Needs `payments:gateway`. Be a gateway: info { id, name, currencies }, handlers { checkout, refund?, webhook? }.
    gateway: (info, handlers) => {
      const id = String(info && info.id);
      const ops = {};
      for (const op of ['checkout', 'refund', 'webhook']) if (handlers && typeof handlers[op] === 'function') ops[op] = handlers[op];
      paymentGateways.set(id, ops);
      send({
        type: 'register_payment_gateway',
        gateway: { id, name: info && info.name, currencies: info && info.currencies, operations: Object.keys(ops) },
      });
    },
  }),
  cli: Object.freeze({
    // Needs `cli:commands`. "mayo plugin:run <slug> <name> [args...]" runs handler({ args }) and prints the returned text.
    command: (name, handler) => {
      setBridge('command:' + String(name), async (_v, c) => {
        const out = await handler(c || { args: [] });
        return out === undefined || out === null ? '' : String(out);
      });
      send({ type: 'register_command', name: String(name) });
    },
  }),
  mail: Object.freeze({
    // Needs `mail:send`. Plain-text email to one address; rate limited per plugin.
    send: (message) => callHostApi('mail.send', { message: message || {} }),
  }),
  admin: Object.freeze({
    // Needs `admin:notices`. A text notice at the top of the admin for users with `capability` (default settings:manage).
    notice: (id, notice) => callHostApi('admin.notice', { id, notice: notice || {} }),
    clearNotice: (id) => callHostApi('admin.clearNotice', { id }),
  }),
  i18n: Object.freeze({
    // Messages from languages/<locale>.json (site language, then 'en'); {name} placeholders are filled from vars.
    locale: siteLocale,
    t: (key, vars) => {
      const k = String(key);
      const msg = (messages[siteLocale] && messages[siteLocale][k]) || (messages[siteLocale.split('-')[0]] && messages[siteLocale.split('-')[0]][k]) || (messages.en && messages.en[k]) || k;
      return String(msg).replace(/\{([a-zA-Z0-9_]+)\}/g, (m, n) => (vars && Object.prototype.hasOwnProperty.call(vars, n) ? String(vars[n]) : m));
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
      if (isNew) send({ type: 'register_shortcode', name: String(name) });
    },
  }),
  routes: Object.freeze({
    // Needs `routes:action`. handler(request) returns { status?, json } | { status?, html } | { redirect }.
    action: (name, handler) => {
      routeActions.set(String(name), handler);
      send({ type: 'register_route_action', name: String(name) });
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
    send({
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
  members: Object.freeze({
    // Needs `members:read`. Levels are shared: any plugin with members:read sees levels granted by others.
    has: (userId, level) => callHostApi('members.has', { userId, level }),
    list: (userId) => callHostApi('members.list', { userId }),
    // Needs `members:grant`. options.expiresAt: ISO date/time in the future (omit for no expiry).
    grant: (userId, level, options) => callHostApi('members.grant', { userId, level, options }),
    revoke: (userId, level) => callHostApi('members.revoke', { userId, level }),
    // Needs `members:grant`. A members-only post then also needs one of `levels` ([] removes it).
    restrict: (postId, levels) => callHostApi('members.restrict', { postId, levels }),
    // Needs `members:read`. The levels a post needs ([] when none).
    restriction: (postId) => callHostApi('members.restriction', { postId }),
  }),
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
    adjust: (model, id, field, delta, options) => callHostApi('models.adjust', { model, id, field, delta, min: options && options.min }),
  }),
  storage: Object.freeze({
    get: (key) => callHostApi('storage.get', { key }),
    set: (key, value) => callHostApi('storage.set', { key, value }),
    delete: (key) => callHostApi('storage.delete', { key }),
  }),
  files: Object.freeze({
    // Needs `files:private`. Private files outside /uploads (base64, max 10 MB, flat names).
    put: (name, contentBase64) => callHostApi('files.put', { name, content: contentBase64 }),
    delete: (name) => callHostApi('files.delete', { name }),
    list: () => callHostApi('files.list', {}),
    // A signed, short-lived download link; check the visitor's right to the file first.
    signedUrl: (name, options) => callHostApi('files.signedUrl', { name, options: options || {} }),
  }),
  secrets: Object.freeze({
    // Needs `secrets:read`. The plugin's own secret (never another plugin's), or null.
    get: (name) => callHostApi('secrets.get', { name }),
  }),
  http: Object.freeze({
    fetch: (url, init) => callHostApi('http.fetch', { url, init: init && typeof init === 'object' ? { method: init.method, headers: init.headers, body: init.body } : undefined }),
  }),
});

const describeError = (err) => (err && err.code ? err.code + ': ' : '') + (err && err.message ? err.message : String(err));

// Errors emitted asynchronously during init (e.g. ERR_ACCESS_DENIED from a blocked net.connect)
// would otherwise kill the process with no reason sent to the host.
const reportInitCrash = (err) => {
  send({ type: 'init_error', error: describeError(err) });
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

    // languages/<locale>.json beside the entry file (max 256 KB each), for ctx.i18n.t.
    try {
      const langDir = require('node:path').join(require('node:path').dirname(entryPath), 'languages');
      for (const file of fs.readdirSync(langDir)) {
        const m = /^([a-z]{2,3}(?:-[a-z0-9]{2,8})?)\.json$/i.exec(file);
        if (!m) continue;
        const full = require('node:path').join(langDir, file);
        if (fs.statSync(full).size > 256 * 1024) continue;
        const data = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (data && typeof data === 'object' && !Array.isArray(data)) messages[m[1]] = data;
      }
    } catch {
      // No languages folder: keys are shown as written.
    }

    const mod = moduleObj.exports;
    if (mod && typeof mod.register === 'function') {
      await mod.register(ctx);
    }
    // Lifecycle: activate({ version, previousVersion }) after approval or an update; deactivate() before stopping.
    for (const ev of ['activate', 'deactivate', 'migrate']) {
      if (mod && typeof mod[ev] === 'function') {
        setBridge('lifecycle:' + ev, async (_v, c) => { await mod[ev](ctx, c || {}); return true; });
        send({ type: 'register_lifecycle', event: ev });
      }
    }
    send({ type: 'ready' });
    process.off('uncaughtException', reportInitCrash);
  } catch (err) {
    reportInitCrash(err);
  }
})();

process.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'api_res') void handleMessage(msg);
  else void requestScope.run(msg.id, () => handleMessage(msg));
});

async function handleMessage(msg) {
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
      send({ type: 'rpc_res', id: msg.id, result: null });
    } else if (msg.type === 'apply_filter') {
      const prio = Number.isInteger(msg.priority) ? msg.priority : 10;
      let val = msg.value;
      for (const h of [...((filterHandlers.get(msg.name) || new Map()).get(prio) || [])]) {
        val = await h(val, msg.context);
      }
      send({ type: 'rpc_res', id: msg.id, result: val });
    } else if (msg.type === 'run_payment_gateway') {
      const ops = paymentGateways.get(msg.gateway);
      const handler = ops && Object.prototype.hasOwnProperty.call(ops, msg.operation) ? ops[msg.operation] : null;
      if (!handler) throw new Error('Unknown payment gateway handler "' + msg.gateway + '.' + msg.operation + '".');
      const result = await handler(msg.payload);
      send({ type: 'rpc_res', id: msg.id, result: result === undefined ? null : result });
    } else if (msg.type === 'run_route_action') {
      const handler = routeActions.get(msg.name);
      if (!handler) throw new Error('Unknown route action "' + msg.name + '".');
      const result = await handler(msg.request);
      send({ type: 'rpc_res', id: msg.id, result: result === undefined ? null : result });
    } else if (msg.type === 'http_req') {
      const handler = routeHandlers[msg.idx];
      if (!handler) {
        send({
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
        // A page of this site, or Stripe's checkout; Mayo refuses anything else.
        redirect(url) {
          if (!sent) {
            sent = true;
            send({ type: 'rpc_res', id: msg.id, result: { redirect: String(url) } });
          }
        },
        json(data) {
          if (!sent) {
            sent = true;
            send({
              type: 'rpc_res',
              id: msg.id,
              result: { status: statusCode, body: data },
            });
          }
        },
        // A text file (csv, txt, json, xml, ics); Mayo sets the headers and always sends it as a download.
        file(name, text) {
          if (!sent) {
            sent = true;
            send({ type: 'rpc_res', id: msg.id, result: { status: statusCode, file: { name: String(name), text: String(text) } } });
          }
        },
        send(data) {
          if (!sent) {
            sent = true;
            send({
              type: 'rpc_res',
              id: msg.id,
              result: { status: statusCode, body: data },
            });
          }
        },
      };
      await handler(msg.req, res);
      if (!sent) {
        send({
          type: 'rpc_res',
          id: msg.id,
          result: { status: statusCode, body: null },
        });
      }
    }
  } catch (err) {
    send({
      type: 'rpc_res',
      id: msg.id,
      error: err && err.message ? err.message : String(err),
    });
  }
}
