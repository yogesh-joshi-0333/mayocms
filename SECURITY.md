# Security Policy

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities.

Report vulnerabilities privately via GitHub Security Advisories:
https://github.com/yogesh-joshi-0333/mayocms/security/advisories/new

This uses GitHub's private vulnerability reporting: only you and the maintainer see the report. If the page says reporting is not available, open a normal issue titled **"Security contact request"** with **no details** about the problem; the maintainer will reply with a private way to send them.

### What is in scope

- This repository: Mayo core (`mayocms`), `create-mayo`, the free plugins and themes in `free-plugins/` and `free-themes/`, the install scripts and the Docker image built from this repository.
- The update and marketplace code in Mayo (signature checks, catalogue, installer).

Out of scope: third-party plugins and themes (report those to their author; if one is listed in the Mayo marketplace, you may also report it here so the listing can be pulled or its version marked as yanked), sites you do not own, and problems that need an admin who already has full access to do something an admin is allowed to do.

## Supported Versions

Mayo is pre-release. Only the newest code on `main` (v0.1.x) gets security fixes; there are no backports yet. This table will list each release line once Mayo is tagged and published.

| Version | Supported |
|---|---|
| `main` / 0.1.x | Yes |
| Older commits | No |

The planned support windows after the first release (proposed, not yet confirmed) and the end-of-life rule are on [Versions and support](https://mayo.devyogesh.com/docs/reference/versions-and-support/) ([source](docs/site/src/content/docs/reference/versions-and-support.mdx)).

## Response Targets and Disclosure Process

> **Proposed defaults.** The times below are the project's proposed targets for a small project. They are not contractual guarantees, and they are not final until the maintainer confirms them; this note will be removed then.

| Step | Target (proposed) |
|---|---|
| Acknowledge your report | within 3 working days |
| First assessment (accepted, need more detail, or not a vulnerability) | within 7 days |
| Fix released for a critical or high severity issue (CVSS 7.0+) | within 30 days of the assessment |
| Fix released for a medium or low severity issue | in the next regular release |

Fixes go to the versions that still get security fixes (see [Supported Versions](#supported-versions)). If a fix will miss its target, the maintainer tells the reporter why and gives a new date.

How a report is handled:

1. You report privately through GitHub Security Advisories (link above). Include the Mayo version (`npx mayo --version`), steps to reproduce and the impact.
2. The maintainer confirms the issue and rates severity with CVSS v3.1.
3. A fix is prepared in the advisory's private fork and tested; the reporter is invited to check it.
4. For confirmed vulnerabilities in released code, a CVE is requested through GitHub (GitHub is a CVE Numbering Authority). Issues only in unreleased code on `main` are fixed and noted in the changelog without a CVE.
5. The fix is released as a new patch version, with a **Security** entry in `CHANGELOG.md`.
6. The advisory is published with the CVE, the affected and fixed versions, a workaround if there is one, and credit to the reporter (unless you ask not to be named).
7. We ask reporters to keep the details private until the advisory is published, and to allow up to 90 days from the report for a fix before disclosing it themselves.

### Where advisories are published

Published advisories are listed at https://github.com/yogesh-joshi-0333/mayocms/security/advisories. To be told about new ones, watch the repository on GitHub with "Security alerts" (or "All activity") turned on. Once Mayo is published on npm, reviewed advisories also reach `npm audit` through the GitHub Advisory Database.

Good-faith research on your own Mayo installation is welcome. Do not test against sites you do not own, and do not access, change or delete other people's data.

## External Security Audit (plan)

Mayo has **not** had an external security audit yet. The intent is to have an independent review before 1.0, covering at least the plugin sandbox and permission checks, authentication and sessions, the upload scanner and media handling, and the updater and marketplace signature checks. No auditor, date or budget has been chosen; this is a plan, not a commitment. When an audit is done, a summary of the findings and the fixes will be published here.

## Plugin Sandbox Architecture & Honest Limits

Mayo runs third-party plugins in an isolated OS child process (`child_process.fork`) with:
- Node's permission model (`--permission --allow-fs-read=<pluginDir> --allow-fs-read=<runnerDir>`)
- No filesystem write access, no `child_process`, no `worker_threads`, no native addons, and no `--allow-net`
- Empty environment (`env: {}`), 64 MB V8 heap limit, 5000 ms init timeout, 1000 ms execution timeout, and crash backoff supervision
- Host-routed `ctx.http.fetch` enforcing per-host `http:fetch:<host>` permissions, post-DNS SSRF blocking (loopback, private, CGNAT, link-local, multicast/reserved IPv4 & IPv6), and cross-host redirect rejection

### Known Limits
Node.js's built-in Permission Model is explicitly documented by Node.js as a defense-in-depth "seat belt" rather than a hardened VM/container boundary against intentionally malicious code. Only install plugins from sources you trust, and review requested permissions before granting them.

In particular, plugin code can reach the runner process's own Node.js internals through the objects it is given. The runner removes the functions that act on other processes (signals, debugger, priority) before loading the plugin, and the permission model still blocks files, child processes and the network, but treat this as damage limitation, not isolation.

## Themes

- **HTML template themes** are rendered by Mayo and cannot run server code.
- **`astro-ssr` themes contain server code that runs inside the main Mayo process, without the plugin sandbox.** Uploading or activating one therefore requires the `plugins:manage` permission (super-admin by default). Treat an `astro-ssr` theme like installing software on your server: only use themes from sources you trust.

## The upload scanner is advisory

Every plugin or theme ZIP is scanned for patterns that look unsafe (network calls, process access, eval and similar) before it is installed. **The scanner is a heuristic, not a guarantee:** code can be written to avoid it. What actually limits a plugin is the sandbox (a separate Node.js process with `--permission`, no file writes, no network except granted hosts) and the permissions an admin approves. What limits a theme with server code is the `plugins:manage` permission. Install plugins and themes only from sources you trust.

## Authentication Hardening

- Until Mayo is installed, `/setup` needs a one-time setup code: the first start writes a random code (80 bits) to `data/setup-token` in the site folder and prints it, so someone else who can reach a new server cannot install it first. `MAYO_SETUP_TOKEN` sets the code for scripted installs. Only one install can run at a time.
- Passwords are hashed with Argon2id; session tokens are stored as SHA-256 hashes.
- Database backups hold every password hash and secret: only a super-admin can download or restore one (admins can still create and list them).
- Passkey (WebAuthn) login verifies the challenge, `origin` (from `PASSKEY_ORIGINS` or `SITE_URL`, never the request `Host`), the relying-party id hash, the user-present flag, the signature and a strictly increasing sign counter. Pending challenges are capped in memory.
- Optional two-factor login (TOTP authenticator apps, RFC 6238): enabled only after a valid code, codes can't be replayed, the second step uses a 5-minute single-use ticket with at most 5 attempts, and turning it off needs the current password. Passkey and application-password sign-ins skip it. Lost phone: `npm run cli -- user:reset-2fa <username>`.
- Cookie-authenticated writes are protected by an Origin/Referer/`Sec-Fetch-Site` CSRF guard. The account endpoints (`/api/v1/auth/*`: sign-in, second step, registration, password reset) are checked the same way **even without a session**, so another site cannot sign a visitor in to an account of its choosing.
- Wrong password guesses are limited per account and per address (`LOGIN_RATE_LIMIT_MAX` failures per 15 minutes). **A lockout is temporary and also applies to the real owner:** after the limit, sign-in for that account or address is refused until the 15-minute window passes (it clears by itself; restarting the server also clears it unless `MAYO_SHARED_STATE=db`). Someone who knows a username can therefore keep that account blocked from signing in by guessing; use passkeys or a reverse-proxy limit if that matters to you. An address has a larger budget (4× the account limit) that signing in does not refill, so one real account cannot be used to keep guessing at others.
- Two-factor: wrong authenticator codes are counted per account across all login tickets; after 15 in an hour, two-factor sign-in for that account is paused for an hour (`MFA_LOCKED`).
- Adding a way to sign in (starting two-factor setup, creating an application password, registering a passkey) asks for the current password again, so a stolen or left-open session cannot plant a lasting way back in.
- The password-reset request answers at the same speed for real and unknown accounts (the email is sent after the answer).
- An application password cannot manage credentials (app passwords, passkeys, two-factor); that needs a signed-in browser session.

## Rate Limits and Reverse Proxies

- Password login is limited per IP and per account (`LOGIN_RATE_LIMIT_MAX`). Comment and form submission, passkey login, setup and password reset share `PUBLIC_RATE_LIMIT_MAX` (per minute per IP); search uses `SEARCH_RATE_LIMIT_MAX`. AI clients (MCP and AI-flagged API calls) are limited per application password or user by `AI_RATE_LIMIT_MAX` (per minute) and `AI_RATE_LIMIT_DAILY_MAX` (per day); at most 50 AI proposals may be pending and they expire after 14 days.
- **Behind nginx, Caddy or a load balancer, set `TRUST_PROXY`** (e.g. `1` for one proxy hop). Without it, every visitor appears as the proxy's IP and shares one rate-limit budget. Leave it empty when Mayo is reachable directly, otherwise clients could spoof `X-Forwarded-For`.

## Deployment Scope

By default Mayo runs as a **single instance** (one Node.js process): rate limits, the page cache and passkey/2FA challenges are held in memory, and the job worker and backup scheduler run in that process.

### Running more than one server

To run several Mayo processes against one database (PostgreSQL or MySQL usually; SQLite works for several processes on one machine), set **`MAYO_SHARED_STATE=db`** on every server:

- Rate-limit counters, passkey challenges and 2FA login tickets are stored in the `shared_state` table. A challenge or ticket is removed atomically when used, so it can't be used twice, even on two servers at once. Expired rows are deleted hourly.
- Only one server (the holder of a 30-second lease that it renews) seeds the post scheduler, prunes old jobs, cleans up shared state and takes the daily backup. If it stops, another server takes over within about 30 seconds. Every server still processes queued jobs; each job is claimed by exactly one.
- When content changes on one server, the others clear their page cache and redirect rules within about 2 seconds.
- Sessions are always in the database, so a visitor stays signed in whichever server answers.
- Not shared: files. Uploads, themes and plugins live in the site folder, so give every server the same site folder (shared disk), or use `STORAGE_PROVIDER=s3` for media and `MAYO_PACKAGES_STORE=db` for themes and plugins. When a plugin is added, updated, removed or switched on one server, the others do the same within about 2 seconds. An update withdraws the consent before the new code is shared, so no server runs new code with the old consent.
- **`MAYO_PACKAGES_STORE=db`** keeps the folders of added themes and plugins in the `kept_folders` table. They are code, so each row carries an HMAC-SHA256 over its path and content, with a key derived from `MAYO_SECRET_KEY` (not in the database). A row with another signature is not unpacked. Without a key of at least 32 characters nothing can be added. What this does not stop: someone who can write to the database can put back an older version that this site signed earlier, or switch an installed plugin on.

## AI assistant keys (bring your own key)

The built-in AI assistant (Admin → AI Assistant, `mayo ai`) calls the provider an admin configures (an OpenAI-compatible endpoint or the Anthropic Messages API) with that admin's API key.

- **At rest:** the key is encrypted with AES-256-GCM (random 12-byte IV per save, authentication tag checked on read) in the `mayo_ai_settings` table. The encryption key is derived with HKDF-SHA256 from `MAYO_SECRET_KEY` in the site `.env` (at least 32 characters), which is not in the database, so a database file or backup alone does not reveal the API key. Without `MAYO_SECRET_KEY` a key cannot be saved (503 with instructions), and if a key is stored but the secret is missing Mayo logs an error at startup. Changing `MAYO_SECRET_KEY` makes the stored key unreadable: enter it again.
- **Never sent out:** the API never returns the key (only its last 4 characters); it is not logged, not in error messages (provider errors have the key masked), not in `AGENTS.md`, the AI context or telemetry. Only the server sends it, to the configured base URL.
- **Who:** only `settings:manage` can change the settings; editors and up (and super admins) can chat. AI-flagged callers (MCP, AI application passwords) cannot use the chat endpoint. The tools the model calls run on the server with the chatting user's permissions, under the AI policy (proposals by default) and the audit log; limits per turn (tool steps, tokens, timeout) and a per-user rate limit apply.
- **Base URL:** by default only public `https://` addresses are accepted (private, loopback and link-local addresses, written or resolved, are refused, redirects are not followed, and an error shows only a short message from the provider's JSON error, never the raw reply). To use a model on your own network, set `MAYO_AI_ALLOW_PRIVATE_URLS=1`.

## Marketplace

- Packages from Mayo's own catalogue must carry a signature from Mayo's built-in publisher key. A custom `MARKETPLACE_URL` must be `https://` (plain http only for localhost), redirects are not followed, and **without `MAYO_MARKETPLACE_KEYS` its packages are checked only by their hash** (Mayo warns at start-up).
- A downloaded package must be the one the catalogue entry names: its own manifest must have the same slug and version, otherwise it is refused (so an older signed version or another signed package cannot be installed under a newer entry). Signing the catalogue metadata itself is planned.

## Search

Search snippets are HTML-escaped by the server; only Mayo's own `<mark>` around a match survives, so the `snippet` field is safe to print as HTML.

## Media

Resized images are WebP without metadata, and the public `-original` file is re-encoded without EXIF (so a photo's GPS position and camera data are not published). GIFs are kept as uploaded.

## Telemetry (opt-in, anonymous)

Mayo sends **nothing** unless an admin opts in: the checkbox in the setup wizard (unchecked by default) or **Settings → Privacy**, which also has **Show exactly what is sent** (the exact JSON).

- **Why:** to learn which Node versions, operating systems, databases and features real installs use, so testing and support go where they matter.
- **What:** a random install id (a UUID created when you opt in, not derived from anything; "Reset install id" replaces it, opting out deletes it), Mayo version, Node major version, OS platform (`win32`/`darwin`/`linux`), database client (`sqlite`/`postgres`/`mysql`), multi-server mode yes/no, counts of posts, users, plugins and models rounded into buckets (`0`, `1-10`, `11-100`, `101-1000`, `1000+`), active theme type (`default`/`astro`/`html`) and whether members sign-up, several languages and S3 storage are on.
- **Never:** URLs, hostnames, IP addresses, emails, names, titles, plugin or theme names, or content. (The receiving server sees the connecting IP, as with any request; it is not part of the report.)
- **How:** at most once a week, by the server that holds the background-work lease only, as one `POST` to `MAYO_TELEMETRY_URL` (default `https://mayo.devyogesh.com/api/telemetry`) with a 5-second timeout, no cookies and no redirects. A failure is logged at debug level and not retried until the next week.
- **Turn off:** untick it in Settings → Privacy, or set `MAYO_TELEMETRY=off` to force it off on the server and hide the option.
