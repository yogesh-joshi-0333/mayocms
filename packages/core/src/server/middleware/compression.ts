/**
 * @module middleware/compression.ts
 * @description Compresses text answers (HTML, JSON, CSS, JavaScript, SVG, XML) with brotli or gzip from `node:zlib`: no
 * extra package. It leaves alone anything that should not be touched: images and other already-compressed files, an
 * answer that already has a Content-Encoding, `Cache-Control: no-transform`, range requests, HEAD, empty answers and
 * answers too small to matter. Not for servers that sit behind a proxy that already compresses (it is harmless there
 * too: the proxy sees a Content-Encoding and passes it through).
 */

import { constants, createBrotliCompress, createGzip, type BrotliCompress, type Gzip } from 'node:zlib';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|x-javascript|xml|xhtml\+xml|rss\+xml|atom\+xml|manifest\+json|ld\+json)|image\/svg\+xml)/i;

/** Picks brotli or gzip from `Accept-Encoding`, honouring `q=0`. */
function chooseEncoding(header: string | undefined): 'br' | 'gzip' | null {
  if (!header) return null;
  const offered = new Map<string, number>();
  for (const part of header.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((p) => /^\s*q\s*=\s*([\d.]+)/.exec(p)?.[1]).find(Boolean);
    offered.set(name.trim(), q === undefined ? 1 : Number(q));
  }
  if ((offered.get('br') ?? 0) > 0) return 'br';
  if ((offered.get('gzip') ?? offered.get('*') ?? 0) > 0) return 'gzip';
  return null;
}

function addVary(res: Response): void {
  const current = String(res.getHeader('Vary') ?? '');
  if (!/accept-encoding/i.test(current)) res.setHeader('Vary', current ? `${current}, Accept-Encoding` : 'Accept-Encoding');
}

export function compressionMiddleware(options: { threshold?: number } = {}): RequestHandler {
  const threshold = options.threshold ?? 1024;
  return (req: Request, res: Response, next: NextFunction): void => {
    const encoding = chooseEncoding(req.headers['accept-encoding'] as string | undefined);
    if (!encoding || req.method === 'HEAD' || req.headers.range) {
      next();
      return;
    }

    const write = res.write.bind(res) as (chunk: unknown, encoding?: unknown, cb?: unknown) => boolean;
    const end = res.end.bind(res) as (chunk?: unknown, encoding?: unknown, cb?: unknown) => Response;
    let stream: Gzip | BrotliCompress | null = null;
    let decided = false;

    const decide = (): void => {
      if (decided) return;
      decided = true;
      const type = String(res.getHeader('Content-Type') ?? '');
      // Event streams (live reload, server-sent events) must be sent as they happen, not buffered in a compressor.
      if (!COMPRESSIBLE.test(type) || /^text\/event-stream/i.test(type)) return;
      addVary(res); // the answer depends on what the client accepts, compressed or not
      const length = Number(res.getHeader('Content-Length') ?? NaN);
      if (
        res.getHeader('Content-Encoding') ||
        /no-transform/i.test(String(res.getHeader('Cache-Control') ?? '')) ||
        res.statusCode === 204 ||
        res.statusCode === 304 ||
        (Number.isFinite(length) && length < threshold)
      ) {
        return;
      }
      res.setHeader('Content-Encoding', encoding);
      res.removeHeader('Content-Length');
      stream =
        encoding === 'br'
          ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
          : createGzip({ level: 6 });
      stream.on('data', (chunk: Buffer) => void write(chunk));
      stream.on('end', () => void end());
      // A source that pipes into the response waits for 'drain' when write() says "full": that now comes from the compressor.
      stream.on('drain', () => void res.emit('drain'));
    };

    // Headers given to writeHead() are not visible to getHeader(): move them to setHeader() first, then decide.
    const writeHead = res.writeHead.bind(res) as (status: number, ...rest: unknown[]) => Response;
    res.writeHead = ((status: number, a?: unknown, b?: unknown): Response => {
      const given = typeof a === 'object' && a !== null && !Array.isArray(a) ? (a as Record<string, number | string | string[]>) : (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, number | string | string[]>) : null);
      if (given) for (const [name, value] of Object.entries(given)) res.setHeader(name, value);
      res.statusCode = status;
      decide();
      return typeof a === 'string' ? writeHead(status, a) : writeHead(status);
    }) as typeof res.writeHead;

    res.write = ((chunk: unknown, enc?: unknown, cb?: unknown): boolean => {
      decide();
      return stream ? stream.write(chunk as Buffer, enc as BufferEncoding, cb as () => void) : write(chunk, enc, cb);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, enc?: unknown, cb?: unknown): Response => {
      decide();
      if (!stream) return end(chunk, enc, cb);
      const body = typeof chunk === 'function' ? undefined : chunk;
      if (body !== undefined && body !== null) {
        if (typeof enc === 'string') stream.write(body as Buffer, enc as BufferEncoding);
        else stream.write(body as Buffer);
      }
      const done = [chunk, enc, cb].find((v) => typeof v === 'function') as (() => void) | undefined;
      if (done) res.once('finish', done);
      stream.end();
      return res;
    }) as typeof res.end;

    next();
  };
}
