# Plugin trust and threat model (ADR-5)

Status: current as of 2026-12-28. Every claim below points at code or a test.

## Who we defend against

| Actor | Goal | Example |
|---|---|---|
| Malicious plugin author | Read secrets, take over the host, pivot to the network | A ZIP that reads `process.env` or opens a socket |
| Compromised plugin update | Same, via a trusted slug | A signed-then-replaced upload |
| Over-privileged admin | Install unreviewed code | Admin with `plugins:manage` uploads a ZIP |
| Buggy plugin | Crash or hang the site | Infinite loop, memory leak |

Out of scope: a malicious Super Admin (they can already run anything), a compromised host OS, and `astro` / `astro-ssr` themes, which run unsandboxed in the Mayo process and are covered by hand review and signing instead (`docs/marketplace-review.md`).

## Layers (outermost first)

1. **Marketplace signing.** The official catalog only installs ZIPs signed by `mayo-2026` over the exact bytes (`services/marketplace/package-signing.ts`).
2. **Static scan at submission.** `scanPackageSecurity(dir, 'plugin')` in `services/shared/security-scanner.ts` runs on upload in `routes/plugins.ts`. Critical findings (fs access and writes, `child_process`, `eval` / `new Function`, `process.exit|kill|abort|chdir|dlopen`) block the upload with a reason list. Warnings (`process.env`, `fetch(`) are shown to the admin. It is a speed bump, not a boundary: regexes can be obfuscated around.
3. **Declared permissions.** `plugin.json` lists capabilities. `plugin-permissions.ts` validates them: unknown names, `hooks:*` and `http:fetch:*` wildcards, and secret setting keys are rejected. Activation requires the admin to grant exactly the declared set (400 on mismatch).
4. **Process isolation.** Each plugin runs in a forked child with Node's `--permission` model and only `--allow-fs-read` for its own directory and the runner (`services/shared/plugin-runner.cjs`). No child processes, workers, native addons or fs writes.
5. **Runtime lockdown inside the child.** Signals, debugger, `process.binding`, `dlopen`, `setuid` and friends, `os.setPriority` are replaced with throwing, non-configurable stubs. Network is blocked on Node 24 by replacing the native socket, UDP and DNS handle methods; the runner refuses to start if it cannot lock them.
6. **Brokered host APIs.** The plugin reaches the host only through `ctx.*` messages. Each call is checked against the granted set in the host. `ctx.http.fetch` goes through the host, enforces the per-host `http:fetch:<host>` list and the SSRF guard (private ranges, DNS pinning). Plugin secrets are stored sealed (AES-GCM when `MAYO_SECRET_KEY` is set) and are readable only by their own plugin with `secrets:read`, or substituted as `{{secret:name}}` by the host in `ctx.http.fetch` (a secret declared with `hosts` in plugin.json is substituted only for those exact hosts, refused before it is read; `hosts` does not bind a plugin that also has `secrets:read`, and the consent screen says so); settings APIs report only that a secret is set.
7. **Quotas and health.** Host calls are rate-limited per plugin (`RPC_PER_MINUTE` in `services/plugins/plugin-limits.ts`, plus hourly mail/fetch/draft caps), the number of active plugins is capped, failures are recorded persistently, and an admin diagnostics view shows per-plugin host calls and refusals (`plugin-diagnostics.ts`). A crashing plugin is restarted with backoff and never takes the site down with it.
8. **Pre-publish check.** `mayo plugin:check <dir>` runs the manifest schema, permission catalogue and scanner locally (and `plugin:pack` refuses a failing folder), so authors and reviewers see the same refusals the installer would make, before upload. It runs no plugin code.

## Enforcement proof (tests)

| Claim | Test |
|---|---|
| Unknown or wildcard permissions rejected | `tests/integration/plugin-permissions.test.ts` (rejects manifests with unknown or wildcard permissions) |
| Granted set must match the manifest | same file (requires grantedPermissions matching manifest) |
| Undeclared hooks, routes, posts, options, storage and fetch are denied at runtime | same file (enforces granted permissions for hooks, routes, posts, options, storage, and http:fetch) |
| Plugin cannot signal, debug or reprioritise another process | `tests/unit/plugin-runner-escape.test.ts` |
| Plugin cannot connect, listen, send or resolve names | `tests/unit/plugin-runner-network.test.ts` |
| Scanner flags fs, exec, eval | `tests/unit/review-docs.test.ts`, `tests/integration/ai-proposals.test.ts` |
| ctx types, runner, host RPC table and catalogues cannot drift | `tests/unit/plugin-ctx-drift.test.ts`, `tests/unit/reference-docs.test.ts` |
| `plugin:check` / `theme:check` refuse what the installer refuses; pack is gated | `tests/unit/package-check.test.ts` |
| Secrets sealed, own-plugin only, never returned by settings APIs | `tests/unit/plugin-secret-sealing.test.ts`, `tests/unit/plugin-secrets-read.test.ts`, `tests/integration/plugin-services.test.ts` |

## Known gaps

- The scanner is pattern based; obfuscated code can pass it. Layers 4 to 6 are the real boundary.
- No CPU or memory limit per plugin child yet; host-call quotas bound what it can ask Mayo to do, but a plugin can still burn its own CPU or exhaust RAM until it is restarted (`plugin-restart-crash.test.ts` covers crash restart only).
- Node 24's permission model does not cover the network natively, so layer 5 patches internals. Re-verify on every Node upgrade (the network test is the guard).
- A plugin may read any file under its own directory, including its own bundled secrets.

## Reporting

Sandbox escapes are security issues: follow `SECURITY.md`.
