/**
 * @module services/routes/themed-page.ts
 * @description Shows a page made by Admin → Routes inside the active theme (header, menus, footer), whatever kind
 * of theme that is. The request goes on to the theme, which is given a virtual page holding one marker; the marker in
 * the finished answer is then replaced by the page's own HTML, so forms and lists do not have to survive the content
 * sanitizer of each theme. Without a marker in the answer (no theme built, or it failed) the plain page is sent.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { PublicPostDTO } from '../content/public-content-service.js';

export interface RoutedPage {
  title: string;
  marker: string;
}

// On globalThis because the Astro SSR bundles carry their own copy of this module.
const g = globalThis as unknown as { __mayo_routed_page__?: AsyncLocalStorage<RoutedPage> };
const store = (g.__mayo_routed_page__ ??= new AsyncLocalStorage<RoutedPage>());

/** The routed page being drawn for this request, if any. */
export const currentRoutedPage = (): RoutedPage | null => store.getStore() ?? null;

/** The virtual page a theme draws for it. */
export function routedPagePost(page: RoutedPage, pathname: string): PublicPostDTO {
  return {
    id: `route-page:${pathname}`,
    postTypeSlug: 'page',
    title: page.title,
    slug: pathname.slice(1).replace(/\//g, '-'),
    excerpt: null,
    contentBlocks: [{ type: 'rawHtml', attrs: { html: `<p>${page.marker}</p>` } }],
    authorName: '',
    publishedAt: null,
    updatedAt: new Date().toISOString(),
    seoTitle: null,
    seoDescription: null,
    visibility: 'public',
    locked: false,
    customFields: {},
  };
}

/** Sends `body` inside the active theme with this status; `plain` is the whole page to send when no theme can. */
export function sendThemed(req: Request, res: Response, next: NextFunction, page: { status: number; title: string; body: string; plain: string }): void {
  const marker = `mayo-route-${randomUUID()}`;
  const cacheControl = res.getHeader('cache-control');
  const { method } = req;
  const original = { writeHead: res.writeHead, write: res.write, end: res.end, flushHeaders: res.flushHeaders };
  const chunks: Buffer[] = [];
  const add = (chunk: unknown, encoding?: unknown): void => {
    if (typeof chunk === 'string') chunks.push(Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8'));
    else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
  };

  res.flushHeaders = () => {};
  res.writeHead = ((_status: number, a?: unknown, b?: unknown) => {
    const headers = typeof a === 'object' && a !== null ? a : b;
    if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
      for (const [name, value] of Object.entries(headers)) if (value !== undefined) res.setHeader(name, value as string | string[]);
    }
    return res;
  }) as typeof res.writeHead;
  res.write = ((chunk: unknown, encoding?: unknown, done?: unknown) => {
    add(chunk, encoding);
    const callback = typeof encoding === 'function' ? encoding : done;
    if (typeof callback === 'function') callback();
    return true;
  }) as typeof res.write;
  res.end = ((chunk?: unknown, encoding?: unknown) => {
    add(chunk, encoding);
    Object.assign(res, original);
    req.method = method;
    const html = Buffer.concat(chunks).toString('utf8');
    const themed = html.replace(new RegExp(`<p[^>]*>\\s*${marker}\\s*</p>`), () => page.body);
    for (const name of ['Content-Length', 'ETag', 'Transfer-Encoding', 'Content-Encoding']) res.removeHeader(name);
    // The route's own rule decides about caching, not the theme.
    if (cacheControl === undefined) res.removeHeader('Cache-Control');
    else res.setHeader('Cache-Control', cacheControl);
    res.status(page.status).type('html').send(themed === html ? page.plain : themed);
    return res;
  }) as typeof res.end;

  // A form shown again with its errors is drawn like any other page.
  if (method !== 'HEAD') req.method = 'GET';
  // 'router': the other saved routes must not answer now.
  store.run({ title: page.title, marker }, () => next('router'));
}
