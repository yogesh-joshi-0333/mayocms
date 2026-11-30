# Security Policy

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities.

Report vulnerabilities privately via GitHub Security Advisories:
https://github.com/yogesh-joshi-0333/mayocms/security/advisories/new

## Plugin Sandbox Architecture & Honest Limits

Mayo runs third-party plugins in an isolated OS child process (`child_process.fork`) with:
- Node's permission model (`--permission --allow-fs-read=<pluginDir> --allow-fs-read=<runnerDir>`)
- No filesystem write access, no `child_process`, no `worker_threads`, no native addons, and no `--allow-net`
- Empty environment (`env: {}`), 64 MB V8 heap limit, 5000 ms init timeout, 1000 ms execution timeout, and crash backoff supervision
- Host-routed `ctx.http.fetch` enforcing per-host `http:fetch:<host>` permissions, post-DNS SSRF blocking (loopback, private, CGNAT, link-local, multicast/reserved IPv4 & IPv6), and cross-host redirect rejection

### Known Limits
Node.js's built-in Permission Model is explicitly documented by Node.js as a defense-in-depth "seat belt" rather than a hardened VM/container boundary against intentionally malicious code. Only install plugins from sources you trust, and review requested permissions before granting them.

## Themes

- **HTML template themes** are rendered by Mayo and cannot run server code.
- **`astro-ssr` themes contain server code that runs inside the main Mayo process, without the plugin sandbox.** Uploading or activating one therefore requires the `plugins:manage` permission (super-admin by default). Treat an `astro-ssr` theme like installing software on your server: only use themes from sources you trust.

## Authentication Hardening

- Passwords are hashed with Argon2id; session tokens are stored as SHA-256 hashes.
- Passkey (WebAuthn) login verifies the challenge, `origin` (from `PASSKEY_ORIGINS` or `SITE_URL`, never the request `Host`), the relying-party id hash, the user-present flag, the signature and a strictly increasing sign counter. Pending challenges are capped in memory.
- Optional two-factor login (TOTP authenticator apps, RFC 6238): enabled only after a valid code, codes can't be replayed, the second step uses a 5-minute single-use ticket with at most 5 attempts, and turning it off needs the current password. Passkey and application-password sign-ins skip it. Lost phone: `npm run cli -- user:reset-2fa <username>`.
- Cookie-authenticated writes are protected by an Origin/Referer/`Sec-Fetch-Site` CSRF guard.

## Rate Limits and Reverse Proxies

- Password login is limited per IP and per account (`LOGIN_RATE_LIMIT_MAX`). Comment and form submission, passkey login, setup and password reset share `PUBLIC_RATE_LIMIT_MAX` (per minute per IP); search uses `SEARCH_RATE_LIMIT_MAX`.
- **Behind nginx, Caddy or a load balancer, set `TRUST_PROXY`** (e.g. `1` for one proxy hop). Without it, every visitor appears as the proxy's IP and shares one rate-limit budget. Leave it empty when Mayo is reachable directly, otherwise clients could spoof `X-Forwarded-For`.

## Deployment Scope

Mayo currently runs as a **single instance** (one Node.js process). Rate limits, the page cache, passkey challenges and the plugin process registry are held in memory, and the job worker and backup scheduler run in that process. Don't run several Mayo processes against the same database yet.
