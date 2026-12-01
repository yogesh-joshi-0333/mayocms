import { randomUUID } from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { redirects } from '../../db/schema.js';

export class RedirectError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'RedirectError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function normalizeRedirectPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    throw new RedirectError('INVALID_FROM_PATH', 'Source path must start with a single "/".', 400);
  }
  const withoutQuery = trimmed.split(/[?#]/)[0] ?? '/';
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.replace(/\/+$/, '');
  }
  return withoutQuery;
}

export function validateRedirectTarget(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new RedirectError('INVALID_TO_URL', 'Target URL is required.', 400);
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      throw new RedirectError('INVALID_TO_URL', 'Protocol-relative URLs (//) are not allowed.', 400);
    }
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RedirectError('INVALID_TO_URL', 'Target URL must be a relative path or an http(s) URL.', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RedirectError('INVALID_TO_URL', 'External target URL must use http or https.', 400);
  }
  return parsed.href;
}

function extractComparablePath(toUrl: string): string | null {
  if (toUrl.startsWith('/')) {
    return normalizeRedirectPath(toUrl);
  }
  return null;
}

async function assertNoLoop(
  db: MayoDB,
  fromPath: string,
  toUrl: string,
  excludeId?: string
): Promise<void> {
  const directTarget = extractComparablePath(toUrl);
  if (!directTarget) return;
  if (directTarget === fromPath) {
    throw new RedirectError('REDIRECT_LOOP', 'Redirect cannot point to itself.', 400);
  }

  const all = await execAll(db.select().from(redirects));
  const byFrom = new Map<string, string>();
  for (const row of all) {
    if (excludeId && row.id === excludeId) continue;
    byFrom.set(row.fromPath, row.toUrl);
  }
  byFrom.set(fromPath, toUrl);

  const visited = new Set<string>([fromPath]);
  let cursor: string | null = directTarget;
  for (let steps = 0; steps < 25 && cursor; steps++) {
    if (visited.has(cursor)) {
      throw new RedirectError('REDIRECT_LOOP', `Redirect loop detected involving '${cursor}'.`, 400);
    }
    visited.add(cursor);
    const nextTo = byFrom.get(cursor);
    cursor = nextTo ? extractComparablePath(nextTo) : null;
  }
}

export async function listRedirects(db: MayoDB) {
  return execAll(db.select().from(redirects).orderBy(desc(redirects.createdAt)));
}

export async function createRedirect(
  db: MayoDB,
  input: { fromPath: string; toUrl: string; statusCode: 301 | 302 }
) {
  const fromPath = normalizeRedirectPath(input.fromPath);
  const toUrl = validateRedirectTarget(input.toUrl);

  const existing = await execGet(db.select().from(redirects).where(eq(redirects.fromPath, fromPath)));
  if (existing) {
    throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${fromPath}' already exists.`, 409);
  }

  await assertNoLoop(db, fromPath, toUrl);

  const id = randomUUID();
  const createdAt = new Date().toISOString();
  await execRun(
    db.insert(redirects).values({
      id,
      fromPath,
      toUrl,
      statusCode: input.statusCode,
      hits: 0,
      createdAt,
    })
  );
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id))))!;
}

export async function updateRedirect(
  db: MayoDB,
  id: string,
  input: { fromPath?: string; toUrl?: string; statusCode?: 301 | 302 }
) {
  const existing = await execGet(db.select().from(redirects).where(eq(redirects.id, id)));
  if (!existing) {
    throw new RedirectError('REDIRECT_NOT_FOUND', 'Redirect not found.', 404);
  }

  const nextFrom = input.fromPath !== undefined ? normalizeRedirectPath(input.fromPath) : existing.fromPath;
  const nextTo = input.toUrl !== undefined ? validateRedirectTarget(input.toUrl) : existing.toUrl;
  const nextCode = input.statusCode ?? (existing.statusCode as 301 | 302);

  if (nextFrom !== existing.fromPath) {
    const conflict = await execGet(db.select().from(redirects).where(eq(redirects.fromPath, nextFrom)));
    if (conflict) {
      throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${nextFrom}' already exists.`, 409);
    }
  }

  await assertNoLoop(db, nextFrom, nextTo, id);

  await execRun(
    db
      .update(redirects)
      .set({ fromPath: nextFrom, toUrl: nextTo, statusCode: nextCode })
      .where(eq(redirects.id, id))
  );
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id))))!;
}

export async function deleteRedirect(db: MayoDB, id: string): Promise<void> {
  const existing = await execGet(db.select({ id: redirects.id }).from(redirects).where(eq(redirects.id, id)));
  if (!existing) {
    throw new RedirectError('REDIRECT_NOT_FOUND', 'Redirect not found.', 404);
  }
  await execRun(db.delete(redirects).where(eq(redirects.id, id)));
}

export async function matchAndRecordRedirect(
  db: MayoDB,
  requestPath: string
): Promise<{ toUrl: string; statusCode: number } | null> {
  let normalized: string;
  try {
    normalized = normalizeRedirectPath(requestPath);
  } catch {
    return null;
  }

  const match = await execGet(db.select().from(redirects).where(eq(redirects.fromPath, normalized)));
  if (!match) return null;

  await execRun(
    db
      .update(redirects)
      .set({ hits: sql`${redirects.hits} + 1` })
      .where(eq(redirects.id, match.id))
  );

  return { toUrl: match.toUrl, statusCode: match.statusCode };
}
