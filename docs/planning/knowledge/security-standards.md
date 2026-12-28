> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Security Standards & Hardening Guide (security-standards.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details the security threat model, cryptographic standards, input validation, authentication, and file upload protections required in Mayo.

---

## 1. Threat Model & Defense In Depth

```
[ Attack Vector: Malicious Upload ]
  -> Defense: Magic byte sniffing (file-type), SVG sanitization, non-executable storage path.

[ Attack Vector: Stored / Reflected XSS ]
  -> Defense: Mayo allowlist sanitiser sanitization on TipTap blocks; strict Content Security Policy (CSP).

[ Attack Vector: SQL / ORM Injection ]
  -> Defense: Exclusively parameterized queries via Drizzle ORM; zero string concatenation.

[ Attack Vector: Brute Force Login ]
  -> Defense: In-memory IP rate limiter (5 attempts per 15 min); Argon2id slow hashing.

[ Attack Vector: Session Hijacking ]
  -> Defense: HttpOnly, SameSite=Lax, Secure cookie attributes; cryptographically random session IDs.
```

---

## 2. Password Hashing Specification

All user passwords must be hashed using **Argon2id** (`argon2` npm library):

```typescript
import argon2 from 'argon2';

export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, {
    type: argon2.argon2id,
    memoryCost: 65536,  // 64 MB
    timeCost: 3,        // 3 iterations
    parallelism: 1
  });
}

export async function verifyPassword(hash: string, plaintext: string): Promise<boolean> {
  return argon2.verify(hash, plaintext);
}
```

---

## 3. Upload & File System Hardening

1. **Magic Number Inspection**: Do not rely on file extensions (`.jpg`) or client-provided `Content-Type`. Inspect the first 4–8 bytes of every uploaded file using the `file-type` package.
2. **SVG Sanitization**: SVG uploads must pass through `dompurify` in XML mode to strip `<script>` tags, foreign objects, and `onload` attributes.
3. **Storage Isolation**: Files are stored in `./uploads/` with randomized UUID filenames (e.g., `d4b8e239-11c7-43f1.webp`).
4. **Execution Prevention**: The web server must explicitly serve the `uploads/` folder with headers:
   ```http
   X-Content-Type-Options: nosniff
   Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox
   ```

---

## 4. Cross-Site Scripting (XSS) Prevention

TipTap block outputs and rich text are sanitized server-side using Mayo's own allowlist HTML sanitiser (`packages/core/src/server/services/content/tiptap-html.ts`, which allows only safe tags such as `p`, `h1`–`h6`, `b`, `i`, `em`, `strong`, `s`, `a`, `ul`, `ol`, `li`, `blockquote`, `pre`, `code`, `img` and blocks `javascript:`/`data:` URLs).
