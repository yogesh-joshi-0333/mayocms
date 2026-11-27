# Security Policy

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities.

Report vulnerabilities privately via GitHub Security Advisories:
https://github.com/yogesh-joshi-0333/mayocms/security/advisories/new

## Plugin Sandbox Architecture & Honest Limits

Mayo runs third-party plugins in an isolated OS child process (`child_process.fork`) with:
- Node's permission model (`--permission --allow-fs-read=<pluginDir> --allow-fs-read=<runnerDir>`)
- No filesystem write access, no `child_process`, no `worker_threads`, no native addons, and no `--allow-net`
- Empty environment (`env: {}`), 64 MB V8 heap limit, 1500 ms init timeout, 1000 ms execution timeout, and crash backoff supervision
- Host-routed `ctx.http.fetch` enforcing per-host `http:fetch:<host>` permissions, post-DNS SSRF blocking (loopback, private, CGNAT, link-local, multicast/reserved IPv4 & IPv6), and cross-host redirect rejection

### Known Limits
Node.js's built-in Permission Model is explicitly documented by Node.js as a defense-in-depth "seat belt" rather than a hardened VM/container boundary against intentionally malicious code. Only install plugins from sources you trust, and review requested permissions before granting them.
