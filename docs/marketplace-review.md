# Marketplace review and signing (F24)

**Decision (owner, 2026-12-03):** every theme and plugin in Mayo's official marketplace is **reviewed by hand and signed** with Mayo's publisher key. Astro themes run unsandboxed in the Mayo process, so a signature means "a person at Mayo read this code".

## How it is enforced

- Mayo ships the public key `mayo-2026` (`BUILT_IN_MARKETPLACE_KEYS` in `services/marketplace/package-signing.ts`).
- For the official catalog (`https://mayo.devyogesh.com/api/marketplace/catalog.json`, the default `MARKETPLACE_URL`) every install **must** carry a valid `mayo-2026` signature over the exact ZIP bytes; otherwise it fails (`SIGNATURE_REQUIRED`, `UNTRUSTED_PUBLISHER`, `INVALID_SIGNATURE`).
- A custom `MARKETPLACE_URL` (self-hosted catalogs, tests) does not use the built-in key; it trusts only `MAYO_MARKETPLACE_KEYS`.
- The **private key** lives only on the owner's PC: `C:\Users\joshi\.mayo\marketplace\mayo-2026.pem`. Never commit it, never upload it, keep an offline backup. If it leaks: generate a new key, ship it in a Mayo release, re-sign everything, remove the old key.

## Review checklist (before signing)

1. **Licence:** our own code, or MIT/BSD/Apache/CC0 with the original licence and credit kept (see Next tasks 13: no HTML Codex without written permission).
2. **Security scan passes** (upload it to a test site: no critical findings). Read every warning and confirm it is harmless (e.g. browser `fetch` to the site's own API).
3. **Read all server-side code:** every `.astro` frontmatter and `.ts/.js/.mjs` file that runs on the server. Only `mayocms/theme`, `mayocms/theme/components/*`, `astro` imports; no file system, child processes, `eval`/`Function`, network calls to other hosts, environment variables or secrets.
4. **Browser code:** no inline scripts (CSP), no third-party trackers or CDNs, no external fonts unless documented.
5. **Works on a fresh site:** install from a ZIP, activate, check home, post, page, archive, search and 404; members-only posts stay locked; no console errors.
6. **Source, not prebuilt:** ship the theme source (type `astro` or `template`) so buyers can edit and duplicate it.
7. **Version:** bump `version` in `theme.json` for every release.

## Theme rules for the marketplace (R-04)

| Theme kind | Runs where | Marketplace rule |
|---|---|---|
| `template` (simple HTML) | In the sandboxed renderer, no server code | Allowed after the checklist. Safest choice. |
| `astro` / `astro-ssr` | **In the Mayo process, unsandboxed** | Only reviewed **and signed** by a Mayo reviewer. Never accept an unreviewed or buyer-uploaded one on a shared host. Source must be readable (no minified or prebuilt-only server code). |

- Uploading, activating, rebuilding or duplicating an `astro` / `astro-ssr` theme needs a **Super Admin**, not just `plugins:manage` (MAYO-05). Admin → Roles shows a warning next to `plugins:manage`.
- A theme author must not rely on a secret, the file system or the network from server code; the checklist above rejects it.
- A theme that needs its own server code or keys is a plugin, not a theme.

## Sign and publish

```bash
# zip the reviewed theme folder (theme.json inside one top folder), then:
npm run cli -- marketplace:sign my-theme-1.2.0.zip --key C:/Users/joshi/.mayo/marketplace/mayo-2026.pem
# copy sha256 + signature into docs/site/marketplace/catalog.json with "publisherKeyId": "mayo-2026",
# upload the ZIP to public_html/mayo/marketplace/themes/ and the catalog to public_html/mayo/api/marketplace/catalog.json
```
