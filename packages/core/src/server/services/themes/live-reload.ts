import { existsSync, mkdirSync, watch, type FSWatcher } from 'node:fs';
import type { Express, NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import type { MayoDB } from '../../db/client.js';
import { getSiteDir } from '../../config/paths.js';
import { ThemeBuildError } from './astro-theme-builder.js';
import {
  getActiveThemeSlug,
  getThemesRootDir,
  listInstalledThemes,
  rebuildAstroTheme,
} from './theme-service.js';

const LIVE_SCRIPT = `(() => {
  const es = new EventSource('/__mayo/live');
  es.addEventListener('reload', () => { window.location.reload(); });
  es.addEventListener('build-error', (e) => { console.error('[mayo-live] Theme build failed, see the Mayo server log.'); });
})();
`;

const LIVE_SNIPPET = '<script src="/__mayo/live.js" defer></script>';

/** Live reload is a developer tool: only a browser on the same machine may subscribe. */
export const MAX_LIVE_CLIENTS = 20;

export function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '::1' || addr === '127.0.0.1' || addr.startsWith('127.') || addr === '::ffff:127.0.0.1';
}

export function startThemeLiveReload(app: Express, db: MayoDB, logger: Logger): () => void {
  const siteDir = getSiteDir();
  const themesRoot = getThemesRootDir(siteDir);
  if (!existsSync(themesRoot)) {
    mkdirSync(themesRoot, { recursive: true });
  }

  const clients = new Set<Response>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let building = false;
  let pendingRebuild = false;
  // Every changed path since the last rebuild, not just the latest one: a
  // later change elsewhere must not erase an edit to the active theme and
  // silently drop its rebuild. Bounded; overflow means "rebuild anyway".
  const changedPaths = new Set<string>();
  let changedUnknown = false;
  let stopped = false;

  const broadcast = (event: 'reload' | 'build-error', payload: Record<string, unknown>) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
      try {
        client.write(frame);
      } catch {
        clients.delete(client);
      }
    }
  };

  app.get('/__mayo/live', (req: Request, res: Response) => {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      res.status(404).end();
      return;
    }
    if (clients.size >= MAX_LIVE_CLIENTS) {
      res.status(503).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    clients.add(res);
    req.on('close', () => {
      clients.delete(res);
    });
  });

  app.get('/__mayo/live.js', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(LIVE_SCRIPT);
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      req.method !== 'GET' ||
      req.path.startsWith('/api/') ||
      req.path.startsWith('/admin') ||
      req.path.startsWith('/setup') ||
      req.path.startsWith('/__mayo/')
    ) {
      next();
      return;
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const chunks: Buffer[] = [];
    let passthrough = false;

    const isHtmlResponse = () => {
      const ct = String(res.getHeader('content-type') ?? '').toLowerCase();
      return ct.includes('text/html');
    };

    const toBuffer = (chunk: unknown, encoding?: BufferEncoding): Buffer => {
      if (Buffer.isBuffer(chunk)) return chunk;
      return Buffer.from(String(chunk), encoding ?? 'utf8');
    };

    res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown): boolean => {
      const enc = typeof encoding === 'string' ? (encoding as BufferEncoding) : undefined;
      const callback = typeof encoding === 'function' ? (encoding as (err?: Error | null) => void) : (cb as ((err?: Error | null) => void) | undefined);

      if (passthrough) {
        return (origWrite as (...a: unknown[]) => boolean)(chunk, encoding, cb);
      }
      if (!isHtmlResponse()) {
        passthrough = true;
        for (const prevChunk of chunks) {
          (origWrite as (c: Buffer) => boolean)(prevChunk);
        }
        chunks.length = 0;
        return (origWrite as (...a: unknown[]) => boolean)(chunk, encoding, cb);
      }
      if (chunk !== undefined && chunk !== null) {
        chunks.push(toBuffer(chunk, enc));
      }
      if (callback) callback(null);
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown): Response => {
      const enc = typeof encoding === 'string' ? (encoding as BufferEncoding) : undefined;
      const callback = typeof encoding === 'function' ? (encoding as () => void) : (cb as (() => void) | undefined);

      if (passthrough) {
        return (origEnd as (...a: unknown[]) => Response)(chunk, encoding, cb);
      }
      if (!isHtmlResponse()) {
        for (const prevChunk of chunks) {
          (origWrite as (c: Buffer) => boolean)(prevChunk);
        }
        chunks.length = 0;
        return (origEnd as (...a: unknown[]) => Response)(chunk, encoding, cb);
      }

      if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
        chunks.push(toBuffer(chunk, enc));
      }

      let html = Buffer.concat(chunks).toString('utf8');
      chunks.length = 0;
      if (!html.includes('/__mayo/live.js') && /<\/body>/i.test(html)) {
        html = html.replace(/<\/body>/i, `${LIVE_SNIPPET}</body>`);
        if (res.getHeader('content-length') !== undefined) {
          res.setHeader('Content-Length', Buffer.byteLength(html, 'utf8'));
        }
      }
      return (origEnd as (...a: unknown[]) => Response)(html, 'utf8', callback);
    }) as typeof res.end;

    next();
  });

  const runRebuild = async () => {
    if (stopped) return;
    if (building) {
      pendingRebuild = true;
      return;
    }

    const activeSlug = await getActiveThemeSlug(db);
    const themes = await listInstalledThemes(db, siteDir);
    const active = themes.find((t) => t.slug === activeSlug);
    if (!active || active.type !== 'astro') {
      changedPaths.clear();
      changedUnknown = false;
      return;
    }

    if (
      !changedUnknown &&
      changedPaths.size > 0 &&
      ![...changedPaths].some((p) => p.startsWith(`${active.slug}/`))
    ) {
      changedPaths.clear();
      return;
    }
    changedPaths.clear();
    changedUnknown = false;

    building = true;
    try {
      await rebuildAstroTheme(db, active.slug, siteDir);
      logger.info({ slug: active.slug }, 'Astro theme rebuilt (live reload)');
      broadcast('reload', { slug: active.slug });
    } catch (err) {
      const message =
        err instanceof ThemeBuildError && err.log
          ? err.log
          : err instanceof Error
            ? err.message
            : String(err);
      logger.warn({ slug: active.slug, err: message }, 'Astro theme live rebuild failed');
      // The build log has file paths: it stays in the server log, never in the broadcast.
      broadcast('build-error', { slug: active.slug });
    } finally {
      building = false;
      if (pendingRebuild && !stopped) {
        pendingRebuild = false;
        scheduleRebuild();
      }
    }
  };

  const scheduleRebuild = () => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void runRebuild();
    }, 300);
  };

  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(themesRoot, { recursive: true }, (_eventType, filename) => {
      if (stopped) return;
      if (typeof filename === 'string') {
        const norm = filename.replaceAll('\\', '/');
        if (
          norm.includes('node_modules/') ||
          norm.split('/').some((part) => part.startsWith('.'))
        ) {
          return;
        }
        if (changedPaths.size >= 100) {
          changedPaths.clear();
          changedUnknown = true;
        } else {
          changedPaths.add(norm);
        }
      } else {
        changedUnknown = true;
      }
      scheduleRebuild();
    });
  } catch (err) {
    logger.warn({ err, themesRoot }, 'Failed to start Astro theme file watcher');
  }

  return () => {
    stopped = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (watcher) {
      watcher.close();
      watcher = null;
    }
    for (const client of clients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    clients.clear();
  };
}
