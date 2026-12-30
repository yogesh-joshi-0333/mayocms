/**
 * @module app.ts
 * @description Express application factory.
 * Configures global middleware pipeline, mounts API routes, admin static assets,
 * and falls through to Astro SSR middleware for public pages.
 *
 * Architecture: Express is the outer HTTP handler. Astro SSR runs as a
 * middleware handler mounted AFTER all Express-owned routes, catching public
 * page requests that fall through.
 *
 * Related: TASK-101, FR-INST-001, FR-THEME-001
 */

import { auditActions } from './middleware/audit-actions.js';
import { createRateLimiter } from './middleware/rate-limit.js';
import { robotsTxt } from '../shared/seo.js';
import { areAiCrawlersAllowed, isIndexingAllowed } from './services/content/search-visibility.js';
import { EMBED_FRAME_SOURCES } from './services/content/embeds.js';
import { fireHook } from './services/plugins/core-hooks.js';
import { ensurePaymentPermission, startPaymentDelivery } from './services/payments/payment-service.js';
import { servePluginAsset } from './services/plugins/plugin-assets.js';
import { serveCart, servePagePart } from './routes/page-parts.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compressionMiddleware } from './middleware/compression.js';
import { parseTrustProxy } from './middleware/rate-limit.js';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import { requestLogSerializers } from './logger.js';
import type { Logger } from 'pino';
import { installGuard } from './middleware/install-guard.js';
import { maintenanceMode } from './middleware/maintenance.js';
import { globalErrorHandler } from './middleware/error-handler.js';
import { requestId } from './middleware/request-id.js';
import { apiRouter } from './routes/api.js';
import { activateInstalledPlugins, startPluginDevWatcher, syncPackages } from './routes/plugins.js';
import { wpJsonRouter } from './routes/wp-v2.js';
import { pluginEngine } from './services/plugins/plugin-engine.js';
import { getEnvConfig } from './config/env.js';
import { refreshServerSettings } from './services/system/server-settings.js';
import { getSessionCookieName, resolveSession } from './services/auth/auth-service.js';
import { draftKeyFor, readDraft, runWithPreviewDraft } from './services/themes/customizer-preview.js';
import { getSiteDir, getUploadsDir, PACKAGE_DIR } from './config/paths.js';
import { cronSecretOk, cronThrottled, noteBadCronTry, runCronCycle, MIN_CRON_SECRET_LENGTH } from './services/jobs/cron-endpoint.js';
import { metricsTokenOk, renderMetrics } from './services/system/metrics.js';
import { isSystemInstalled, restoreInstalledMarker } from './services/installer/health-check.js';
import { ensureSetupToken, setupTokenIsHashOnly } from './services/installer/setup-token.js';
import { publicRouteCache } from './services/cache/route-cache.js';
import { publicPathMiddleware } from './services/content/i18n-service.js';
import { CONSENT_PATH, consentMiddleware, consentRoute, currentConsent } from './services/plugins/consent.js';
import { pageViewMiddleware } from './services/plugins/page-view.js';
import { getDatabase } from './db/client.js';
import { getHealthReport, getMayoVersion } from './services/system/system-info.js';
import { assistantKeyWithoutSecret } from './services/ai/assistant-config.js';
import { SECRET_KEY_HELP } from './services/ai/secret-box.js';
import { sitemapXml } from './services/content/sitemap.js';
import { feedDocument, type FeedFormat, type FeedScope } from './services/content/feed.js';
import { getPublicSiteSettings } from './services/content/public-content-service.js';
import { pluginPageOwner } from './services/plugins/plugin-pages.js';
import { newVisitorValue, usesVisitor, visitorCookie, VISITOR_COOKIE } from './services/plugins/plugin-visitor.js';
import { invalidateRedirectCache, isReservedPath, matchAndRecordRedirect, recordNotFound } from './services/content/redirect-service.js';
import { canonicalHostRedirect, canonicalPathRedirect } from './services/content/canonical-url.js';
import { ensureActiveThemeBuild, handleCustomThemeRequest } from './services/themes/theme-service.js';
import { startThemeLiveReload } from './services/themes/live-reload.js';
import { registerBuiltinJobHandlers } from './services/jobs/builtin-jobs.js';
import { registerWebhookEventBridge } from './services/webhooks/webhook-service.js';
import { loadSiteRoutes, watchSiteFiles } from './site-app.js';
import { invalidateNoCodeRoutes, noCodeRoutesHandler } from './services/routes/no-code-routes.js';
import { describeModelSync, syncModelFiles } from './services/schema/model-files.js';
import { mediaCspSource } from './services/media/storage-provider.js';
import { uploadResponseHeaders } from './services/media/upload-headers.js';
import { API_VERSION } from './http/api-version.js';
import { createPolicyLimiter } from './middleware/rate-limit.js';
import { OPENAPI_FILE, renderApiExplorer } from './http/openapi.js';

export interface AppConfig {
  logger: Logger;
}

/**
 * Query params that may make a separate cached page; anything else bypasses the page cache. Not `q`: every search
 * word would become an entry, and a few hundred made-up words would push out all real pages.
 */
const CACHEABLE_QUERY_PARAMS = new Set(['page']);

export function buildPublicCacheKey(path: string, query: Record<string, unknown>): string | null {
  const keys = Object.keys(query);
  if (keys.some((k) => !CACHEABLE_QUERY_PARAMS.has(k))) return null;
  const parts = keys
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(query[k]))}`);
  return parts.length ? `${path}?${parts.join('&')}` : path;
}

/** Files whose name carries a hash of their content (`/assets/x-3fa9c1d2.js`, `/_astro/y.v7wz_no.css`) never change. */
const HASHED_ASSET = /[\\/](?:assets|_astro)[\\/][^\\/]*[-.][A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;
function immutableWhenHashed(res: Response, filePath: string): void {
  if (HASHED_ASSET.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
}

export async function createApp(config: AppConfig): Promise<Express> {
  registerBuiltinJobHandlers();
  registerWebhookEventBridge(() => {
    const baseDir = getSiteDir();
    const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
    return getDatabase(dbPath).db;
  });
  // The marker file can be lost (a wiped disk) while the database still holds the site: put it back before anything asks.
  await restoreInstalledMarker(getSiteDir());
  // Not installed yet: create the one-time setup code now, so it can be printed and read from data/setup-token.
  if (!isSystemInstalled(getSiteDir()) && !setupTokenIsHashOnly()) ensureSetupToken(getSiteDir());
  const app = express();
  // Settings saved in the admin apply while Mayo runs, also when another copy of it saved them.
  await refreshServerSettings(true);
  let trustProxy: string | null = null;
  const applyTrustProxy = (): void => {
    const next = getEnvConfig().TRUST_PROXY;
    if (next !== trustProxy) app.set('trust proxy', parseTrustProxy((trustProxy = next)));
  };
  applyTrustProxy();
  app.use(async (_req: Request, _res: Response, next: NextFunction) => {
    await refreshServerSettings().catch((err: unknown) => config.logger.error({ err }, 'Saved settings could not be read; keeping the last ones.'));
    applyTrustProxy();
    next();
  });
  const env = getEnvConfig();

  // ---------------------------------------------------------------------------
  // Global Middleware Pipeline
  // ---------------------------------------------------------------------------

  app.use(requestId());

  // Structured HTTP request logging
  app.use(pinoHttp({ logger: config.logger, autoLogging: true, serializers: requestLogSerializers }));

  // Security headers via Helmet
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"], // Admin React SPA needs inline for dev
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          // W13: <audio> plays uploaded MP3/M4A files only: from this site, or the cloud storage uploads are kept in.
          mediaSrc: [() => mediaCspSource()],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          // 'self' stays: the Customise preview frames this same site (before embeds
          // it came from default-src). Embed blocks add only the allow-listed
          // providers (embeds.ts); click-to-load is the default.
          frameSrc: ["'self'", ...EMBED_FRAME_SOURCES],
          frameAncestors: ["'none'"],
          // Browsers send violation reports here (see the /csp-report route below).
          reportUri: ['/csp-report'],
          // Helmet adds this by default; on plain-HTTP installs it rewrites every request to https:// and breaks the site.
          upgradeInsecureRequests: null,
        },
      },
      // Not helmet's `no-referrer`: with it browsers send `Origin: null` for this site's own plain forms, and the
      // origin checks below and in consent.ts then refuse them. Other sites still get no referrer.
      referrerPolicy: { policy: 'same-origin' },
      // HSTS is added below, and only for requests that arrived over HTTPS.
      strictTransportSecurity: false,
    })
  );
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.secure && env.HSTS_MAX_AGE > 0) {
      res.setHeader('Strict-Transport-Security', `max-age=${env.HSTS_MAX_AGE}${env.HSTS_INCLUDE_SUBDOMAINS === 'true' ? '; includeSubDomains' : ''}`);
    }
    next();
  });

  // CSP violation reports: logged (trimmed, never stored), answered 204. Own small body parser for the report types.
  app.post(
    '/csp-report',
    createPolicyLimiter('public-write', 'csp-report'),
    express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '16kb' }),
    (req: Request, res: Response) => {
      const raw = JSON.stringify(req.body ?? {});
      config.logger.warn({ cspReport: raw.slice(0, 1000) }, 'CSP violation report');
      res.status(204).end();
    }
  );

  // RFC 9116 security contact. Private reporting goes through GitHub Security Advisories (see SECURITY.md).
  app.get('/.well-known/security.txt', (_req: Request, res: Response) => {
    const expires = new Date(Date.now() + 180 * 86400000).toISOString();
    res
      .type('text/plain')
      .set('Cache-Control', 'public, max-age=86400')
      .send(
        `Contact: https://github.com/yogesh-joshi-0333/mayocms/security/advisories/new\nExpires: ${expires}\nPolicy: https://github.com/yogesh-joshi-0333/mayocms/blob/main/SECURITY.md\nPreferred-Languages: en\n`
      );
  });

  // CORS — explicit localhost allowlist in development, configurable via CORS_ORIGIN in production
  const corsOrigins = (): string[] => getEnvConfig().CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
  const devOrigins = [
    'http://localhost:4444',
    'http://127.0.0.1:4444',
    'http://localhost:4321',
    'http://localhost:5173',
  ];
  app.use(
    cors((_req, done) => {
      const allowed = corsOrigins();
      done(null, { origin: env.NODE_ENV === 'production' ? (allowed.length > 0 ? allowed : false) : devOrigins, credentials: true });
    })
  );

  // Parse cookies (session tokens)
  app.use(cookieParser());

  // Brotli/gzip for text answers (HTML, JSON, CSS, JavaScript); built in, no extra package.
  app.use(compressionMiddleware());

  // Exact origins (scheme://host:port) from CORS_ORIGIN; malformed entries are ignored.
  const normalizeOrigin = (raw: string): string | null => {
    if (raw === 'null') return null;
    try {
      const parsed = new URL(raw);
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null;
    } catch {
      return null;
    }
  };
  const allowedCorsOrigins = () => new Set(corsOrigins().map(normalizeOrigin).filter((o): o is string => o !== null));

  // CSRF Origin/Referer guard for cookie-authenticated state-changing API requests
  // Also guards developer routes from routes.ts (see site-app.ts).
  const csrfOriginGuard = (req: Request, res: Response, next: NextFunction): void => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      next();
      return;
    }
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    // Sign-in, registration and password-reset endpoints are checked without a session too: otherwise another site
    // could submit a form that signs the visitor in to an account of its own choosing ("login CSRF").
    // Case-insensitive, because Express matches routes that way.
    const accountEndpoint = /^\/api\/v1\/auth\//i.test(req.originalUrl.split('?')[0] ?? '');
    if ((!cookies?.[getSessionCookieName()] && !accountEndpoint) || req.headers.authorization?.startsWith('Basic ')) {
      next();
      return;
    }
    const host = req.get('host');
    const origin = req.get('origin');
    const referer = req.get('referer');
    const secFetchSite = req.get('sec-fetch-site');

    // A front end on an origin listed in CORS_ORIGIN is marked same-site or cross-site by the browser. Let it through
    // only when its Origin header matches a listed origin exactly (scheme, host and port); a Referer is not enough.
    if (
      secFetchSite &&
      secFetchSite !== 'same-origin' &&
      secFetchSite !== 'none' &&
      !(origin !== undefined && allowedCorsOrigins().has(normalizeOrigin(origin) ?? ''))
    ) {
      res.status(403).json({
        success: false,
        error: { code: 'CSRF_ORIGIN_MISMATCH', message: 'Cross-site mutation blocked.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const validateOriginUrl = (raw: string, headerName: string): boolean => {
      if (raw === 'null') {
        res.status(403).json({
          success: false,
          error: { code: 'CSRF_INVALID_ORIGIN', message: `Null ${headerName} header blocked.`, httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return false;
      }
      try {
        const parsed = new URL(raw);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          res.status(403).json({
            success: false,
            error: { code: 'CSRF_INVALID_ORIGIN', message: `Invalid ${headerName} scheme.`, httpStatus: 403 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return false;
        }
        const allowedHosts = new Set<string>();
        if (host) allowedHosts.add(host);
        for (const allowed of corsOrigins()) {
          try {
            allowedHosts.add(new URL(allowed).host);
          } catch {
            // ignore malformed CORS_ORIGIN entry
          }
        }
        if (allowedHosts.size > 0 && !allowedHosts.has(parsed.host)) {
          res.status(403).json({
            success: false,
            error: { code: 'CSRF_ORIGIN_MISMATCH', message: 'Cross-origin mutation blocked.', httpStatus: 403 },
            meta: { timestamp: new Date().toISOString(), version: API_VERSION },
          });
          return false;
        }
        return true;
      } catch {
        res.status(403).json({
          success: false,
          error: { code: 'CSRF_INVALID_ORIGIN', message: `Invalid ${headerName} header.`, httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return false;
      }
    };

    if (origin !== undefined) {
      if (!validateOriginUrl(origin, 'Origin')) return;
    } else if (referer !== undefined) {
      if (!validateOriginUrl(referer, 'Referer')) return;
    }
    next();
  };
  app.use(['/api/v1', '/wp-json'], csrfOriginGuard);

  // A visitor cookie, only on the pages and routes of a plugin allowed to use one (e.g. a shop's cart).
  app.use((req: Request, res: Response, next: NextFunction) => {
    const plugin = /^\/api\/v1\/([a-z0-9-]+)(?:\/|$)/.exec(req.path)?.[1] ?? pluginPageOwner(req.path);
    if (plugin && usesVisitor(plugin) && !visitorCookie(req.headers.cookie)) {
      const value = newVisitorValue();
      res.cookie(VISITOR_COOKIE, value, { httpOnly: true, sameSite: 'lax', secure: getEnvConfig().SITE_URL.startsWith('https://'), maxAge: 30 * 86_400_000, path: '/' });
      // Visible to this very request too, so the first page already has an id.
      req.headers.cookie = `${req.headers.cookie ? `${req.headers.cookie}; ` : ''}${VISITOR_COOKIE}=${value}`;
    }
    next();
  });

  // Stripe webhooks must be verified against the exact bytes Stripe sent, so this one path is read raw
  // (before the JSON parser, which then skips it).
  app.use(['/api/v1/payments/webhooks/stripe', '/api/v1/payments/webhooks/razorpay'], express.raw({ type: 'application/json', limit: '1mb' }));
  // Plugin gateway webhooks: any content type (some providers post form data), smaller limit.
  app.use('/api/v1/payments/gateways', express.raw({ type: () => true, limit: '256kb' }));

  // Parse JSON & URL-encoded bodies (tight 2MB limit; file uploads use multer)
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  // Default site icon (before the install guard so the setup wizard gets it too).
  // Browsers ask for /favicon.ico even without a <link>; 204 avoids a console 404.
  app.get('/favicon.svg', (_req: Request, res: Response) => {
    res
      .type('image/svg+xml')
      .set('Cache-Control', 'public, max-age=86400')
      .send(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#3b82f6"/><text x="16" y="22" font-family="system-ui,sans-serif" font-size="17" font-weight="700" text-anchor="middle" fill="#fff">M</text></svg>'
      );
  });
  // Liveness: the process answers, nothing else is checked (no database), so an orchestrator never restarts a
  // healthy process because the database is slow. Readiness: 200 only when the database answers within 1 s.
  app.get('/healthz', (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store').status(200).json({ status: 'ok' });
  });
  app.get('/readyz', async (_req: Request, res: Response) => {
    let ok = false;
    const started = Date.now();
    try {
      const report = await Promise.race([
        getHealthReport(getDatabase().db),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000).unref()),
      ]);
      ok = report?.status === 'healthy';
    } catch {
      ok = false;
    }
    res
      .set('Cache-Control', 'no-store')
      .status(ok ? 200 : 503)
      .json({ status: ok ? 'ready' : 'unavailable', checks: [{ name: 'database', status: ok ? 'ok' : 'fail', ms: Date.now() - started }] });
  });
  // Prometheus metrics: off (404) unless METRICS_TOKEN (16+ chars) is set; then Bearer-token only.
  app.get('/metrics', async (req: Request, res: Response) => {
    const token = process.env.METRICS_TOKEN;
    if (!token || token.length < 16) return void res.status(404).end();
    if (!metricsTokenOk(req.headers.authorization, token)) return void res.set('WWW-Authenticate', 'Bearer').status(401).end();
    res.set('Cache-Control', 'no-store').type('text/plain; version=0.0.4').send(await renderMetrics(getDatabase().db, getMayoVersion()));
  });
  // Scheduled jobs through a web address (HO4): off (404) unless CRON_SECRET (16+ chars) is set; Bearer secret only.
  app.post('/api/v1/jobs/run', async (req: Request, res: Response) => {
    const secret = process.env.CRON_SECRET;
    res.set('Cache-Control', 'no-store');
    if (!secret || secret.length < MIN_CRON_SECRET_LENGTH) return void res.status(404).end();
    if (cronThrottled()) return void res.set('Retry-After', '60').status(429).end();
    if (!cronSecretOk(req.headers.authorization, secret)) {
      noteBadCronTry();
      return void res.set('WWW-Authenticate', 'Bearer').status(401).end();
    }
    if (!isSystemInstalled(getSiteDir())) return void res.status(503).json({ status: 'not-installed' });
    try {
      await runCronCycle(getDatabase().db);
      res.json({ status: 'ok' });
    } catch (err) {
      config.logger.error({ err }, 'Scheduled job run failed');
      res.status(500).json({ status: 'failed' });
    }
  });
  app.get('/favicon.ico', (_req: Request, res: Response) => {
    res.status(204).end();
  });

  // ---------------------------------------------------------------------------
  // Installation Guard — Redirect to /setup if not installed
  // ---------------------------------------------------------------------------
  app.use(installGuard());
  // 503 for visitors while maintenance mode is on or an update runs; admins pass.
  app.use(maintenanceMode());
  // Themes and plugins another copy of Mayo added, removed or switched (MAYO_SHARED_STATE=db). No-op in memory mode.
  app.use(async (req: Request, _res: Response, next: NextFunction) => {
    const managing = /^\/api\/v1\/(?:themes|plugins|marketplace)(?:\/|$)/i.test(req.path);
    await syncPackages((slug, err) => config.logger.error({ err, slug }, `Plugin '${slug}' failed to start; it stays marked active.`), managing).catch((err: unknown) =>
      config.logger.error({ err }, 'Themes and plugins could not be compared with the other servers')
    );
    next();
  });
  // The visitor's cookie choice is visible to everything that renders this request.
  app.use(consentMiddleware());
  app.use(publicPathMiddleware());

  // Canonical host (task 119): the www/bare twin of the configured SITE_URL host, and plain http
  // on that host, 301 to the canonical address. Only that twin moves (staging/preview hosts are
  // left alone), and the admin, API, setup and uploads are exempt so a wrong SITE_URL can never
  // lock the owner out; feeds, sitemap and robots.txt are public addresses and do move.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const seoAddress = /^\/(?:robots\.txt|sitemap(?:-[^/]+)?\.xml|feed\.(?:xml|atom|json)|(?:category|tag|author)\/[^/]+\/feed\.(?:xml|atom|json))$/i.test(req.path);
    if (isReservedPath(req.path) && !seoAddress) return next();
    const queryAt = req.originalUrl.indexOf('?');
    const target = canonicalHostRedirect(getEnvConfig().SITE_URL, {
      protocol: req.protocol,
      host: req.headers.host ?? '',
      path: req.path,
      search: queryAt === -1 ? '' : req.originalUrl.slice(queryAt),
      forwardedProto: req.headers['x-forwarded-proto'] as string | undefined,
    });
    if (!target) return next();
    res.redirect(301, target);
  });

  // ---------------------------------------------------------------------------
  // Static Asset Routes
  // ---------------------------------------------------------------------------

  // Serve uploaded media files. Uploads are visitor-supplied content on this origin:
  // nosniff everywhere, a sandbox CSP on images, PDFs inline (see upload-headers.ts).
  app.use('/uploads', express.static(getUploadsDir(), {
    maxAge: '30d',
    setHeaders: (res, filePath) => {
      for (const [name, value] of Object.entries(uploadResponseHeaders(filePath))) res.setHeader(name, value);
    },
  }));
  // Active plugins' CSS, images and fonts (never JavaScript; see plugin-assets.ts).
  app.get(/^\/plugin-assets\//, servePluginAsset);
  // Mayo's own page parts for plugin pages, and the visitor's cart for the side drawer.
  app.get(/^\/__mayo\/parts\.(css|js)$/, servePagePart);
  app.get('/__mayo/cart', serveCart);

  // Serve built Admin / Setup React SPA static assets
  const adminDistDir = join(PACKAGE_DIR, 'dist', 'admin');
  if (existsSync(adminDistDir)) {
    // Vite names the files under /assets after their content, so those never change and can be cached for a year.
    app.use('/admin-assets', express.static(adminDistDir, { maxAge: '1d', setHeaders: immutableWhenHashed }));
  }

  // ---------------------------------------------------------------------------
  // Setup Wizard Route (/setup)
  // Serves the built React Setup Wizard SPA (TASK-105), with fallback if unbuilt
  // ---------------------------------------------------------------------------
  app.get('/setup', (_req: Request, res: Response) => {
    if (isSystemInstalled(getSiteDir())) {
      res.redirect(302, '/admin');
      return;
    }
    const setupHtmlPath = join(adminDistDir, 'setup.html');
    if (existsSync(setupHtmlPath)) {
      res.status(200).sendFile(setupHtmlPath);
      return;
    }
    res.status(200).send(getSetupPageHTML());
  });

  // ---------------------------------------------------------------------------
  // API Routes (/api/v1/*) & WordPress-Compatible REST API (/wp-json/wp/v2/*)
  // ---------------------------------------------------------------------------
  // Cookie consent choice (a plain form; slot handlers read it as `consent`), see services/plugins/consent.ts.
  app.post(CONSENT_PATH, consentRoute());
  // OpenAPI 3.1 description of /api/v1 (generated, committed, drift-checked by a test). Public, read-only.
  const sendOpenApi = (_req: Request, res: Response): void => {
    try {
      res.type('application/json').send(readFileSync(OPENAPI_FILE, 'utf8'));
    } catch {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'OpenAPI description is not available' } });
    }
  };
  app.get('/api/openapi.json', sendOpenApi);
  app.get('/api/v1/openapi.json', sendOpenApi);
  // Offline API explorer: one static page built from the same file, no outside assets.
  app.get('/api/docs', (_req, res) => {
    try {
      res.type('html').send(renderApiExplorer(JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'))));
    } catch {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'OpenAPI description is not available' } });
    }
  });
  app.use('/api/v1', auditActions, apiRouter());
  app.use('/wp-json', auditActions, wpJsonRouter());
  // An unknown API address answers in the API's own format, not with the site's HTML 404 page.
  app.use('/api/v1', (_req, res) => {
    res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'There is no API endpoint at this address.', httpStatus: 404 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });
  app.use('/wp-json', (_req, res) => {
    res.status(404).json({ code: 'rest_no_route', message: 'No route was found matching the URL and request method.', data: { status: 404 } });
  });
  await activateInstalledPlugins((slug, err) =>
    config.logger.error({ err, slug }, `Plugin '${slug}' failed to start; it stays marked active.`)
  );
  fireHook('plugins_loaded', {});
  // Sites installed before payments existed get the payments:manage permission at boot.
  if (isSystemInstalled(getSiteDir())) await ensurePaymentPermission(getDatabase());
  // Payment hooks a plugin has not accepted yet are retried until it does.
  app.locals.stopPaymentDelivery = startPaymentDelivery(() => getDatabase());
  if (isSystemInstalled(getSiteDir())) {
    const baseDir = getSiteDir();
    const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
    const { db } = getDatabase(dbPath);
    if (await assistantKeyWithoutSecret(getDatabase(dbPath))) {
      config.logger.error(`An AI assistant API key is stored but MAYO_SECRET_KEY is missing or too short, so the assistant cannot run. ${SECRET_KEY_HELP}`);
    }
    const outcome = await ensureActiveThemeBuild(db, baseDir);
    if (outcome === 'rebuilt') {
      config.logger.info('Rebuilt active Astro theme at startup');
    } else if (outcome === 'fallback-default') {
      config.logger.error('Active Astro theme failed to build at startup; fell back to default theme');
    }
  }
  // Live reload while building plugins (never in production; see startPluginDevWatcher).
  if (env.NODE_ENV === 'development') startPluginDevWatcher(config.logger);
  void pluginEngine.hooks.emit('init', { version: '0.1.0' });
  void pluginEngine.hooks.emit('rest_api_init', { namespaces: ['mayo/v1', 'wp/v2'] });

  // ---------------------------------------------------------------------------
  // SEO Endpoints: /robots.txt & /sitemap.xml
  // ---------------------------------------------------------------------------
  // Feeds: the site, one category, tag or author — each as RSS, Atom and JSON Feed (task 117).
  app.get(/^\/(?:feed\.(xml|atom|json)|(category|tag|author)\/([^/]+)\/feed\.(xml|atom|json))$/, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ext = (req.params[0] ?? req.params[3]) as string;
      const format: FeedFormat = ext === 'xml' ? 'rss' : (ext as FeedFormat);
      let slug = req.params[2] ?? '';
      try { slug = decodeURIComponent(slug); } catch { /* keep the raw segment; it simply will not match */ }
      const scope: FeedScope =
        req.params[1] === undefined
          ? { kind: 'site' }
          : req.params[1] === 'author'
            ? { kind: 'author', username: slug }
            : { kind: 'term', taxonomy: req.params[1] === 'category' ? 'category' : 'post_tag', slug };
      const site = await getPublicSiteSettings();
      const body = await publicRouteCache.cachedText(`xml:feed:${req.path}`, () =>
        feedDocument(getEnvConfig().SITE_URL.replace(/\/+$/, ''), site.siteTitle, site.siteTagline, format, scope, req.path)
      );
      if (body === null) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      res.type(format === 'rss' ? 'application/rss+xml' : format === 'atom' ? 'application/atom+xml' : 'application/feed+json').send(body);
    } catch (err) {
      next(err);
    }
  });

  // The search page runs the same query as the search API, so it shares the API's limit (also under a language prefix).
  app.get(/^(?:\/[a-z]{2,3}(?:-[a-z0-9]{2,8})?)?\/search\/?$/i, createRateLimiter({ name: 'search', max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 }));

  // Indexing switched off in Settings: public pages say so too (robots.txt alone is only a request).
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isReservedPath(req.path)) {
      next();
      return;
    }
    void isIndexingAllowed().then((allowed) => {
      if (!allowed) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      next();
    }, next);
  });

  app.get('/robots.txt', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      res.type('text/plain').send(robotsTxt(getEnvConfig().SITE_URL, await isIndexingAllowed(), await areAiCrawlersAllowed()));
    } catch (err) {
      next(err);
    }
  });

  app.get(['/sitemap.xml', '/sitemap-:page.xml'], async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = req.params.page === undefined ? undefined : Number(req.params.page);
      const xml =
        page === undefined || Number.isInteger(page)
          ? await publicRouteCache.cachedText(`xml:sitemap:${page ?? ''}`, () => sitemapXml(getEnvConfig().SITE_URL.replace(/\/+$/, ''), page))
          : null;
      if (xml === null) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      res.type('application/xml').send(xml);
    } catch (err) {
      next(err);
    }
  });

  // ---------------------------------------------------------------------------
  // Admin SPA Route (/admin/*)
  // Serves the built White-Label React Admin SPA (TASK-203)
  // ---------------------------------------------------------------------------
  app.use('/admin', (_req: Request, res: Response) => {
    const adminHtmlPath = join(adminDistDir, 'index.html');
    if (existsSync(adminHtmlPath)) {
      res.status(200).sendFile(adminHtmlPath);
      return;
    }
    res.status(503).json({
      success: false,
      error: {
        code: 'ADMIN_NOT_BUILT',
        message: 'Admin SPA bundle not found. Run npm run build first.',
        httpStatus: 503,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // ---------------------------------------------------------------------------
  // Several servers on one database (MAYO_SHARED_STATE=db): drop cached pages and redirect
  // rules when another server changed content. No-op in memory mode.
  // ---------------------------------------------------------------------------
  app.use(async (_req: Request, _res: Response, next: NextFunction) => {
    try {
      if (await publicRouteCache.syncShared()) invalidateRedirectCache();
    } catch (err) {
      config.logger.error({ err }, 'Shared page-cache version check failed');
    }
    next();
  });

  // The 404 log (#118): count public addresses that answer 404, for the redirect manager.
  // Counts are buffered in memory and flushed periodically (see redirect-service), so an
  // unauthenticated flood of 404s runs no database query per request.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && !isReservedPath(req.path)) {
      res.once('finish', () => {
        if (res.statusCode !== 404 || !isSystemInstalled(getSiteDir())) return;
        recordNotFound(getDatabase().db, req.path).catch((err) =>
          config.logger.warn({ err, path: req.path }, 'Failed to record a 404')
        );
      });
    }
    next();
  });

  // ---------------------------------------------------------------------------
  // URL Redirects Middleware (before page cache & Astro SSR)
  // ---------------------------------------------------------------------------
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    if (isReservedPath(req.path)) {
      next();
      return;
    }
    try {
      const { db } = getDatabase();
      const match = await matchAndRecordRedirect(db, req.path, (err) =>
        config.logger.warn({ err }, 'Failed to record redirect hit')
      );
      if (match) {
        if (match.statusCode === 410) {
          res
            .status(410)
            .set('X-Robots-Tag', 'noindex, follow')
            .type('text/html')
            .send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>410 Gone</title></head><body><h1>410 Gone</h1><p>This page has been removed.</p></body></html>');
          return;
        }
        res.redirect(match.statusCode, match.toUrl);
        return;
      }
    } catch (err) {
      config.logger.error({ err, path: req.path }, 'Redirect lookup failed');
    }
    next();
  });

  // page_view action for plugins (R4c): public HTML pages, cache hits included; fires after the response.
  app.use(pageViewMiddleware());

  // ---------------------------------------------------------------------------
  // Customiser preview (C17): `?mayo_preview=1` renders the caller's own unsaved draft.
  // Only a session with settings:manage gets the draft; the response is never cached.
  // ---------------------------------------------------------------------------
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.query.mayo_preview === undefined || (req.method !== 'GET' && req.method !== 'HEAD') || isReservedPath(req.path)) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    void (async () => {
      const token = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()];
      const session = token ? await resolveSession(getDatabase().db, token) : null;
      const canManage =
        session && (session.user.roleId === 'super-admin' || session.user.permissions.includes('settings:manage'));
      if (!canManage) {
        next();
        return;
      }
      // The admin customiser frames this page; allow same-origin framing for this response only.
      const csp = res.getHeader('Content-Security-Policy');
      if (typeof csp === 'string') {
        res.setHeader('Content-Security-Policy', csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
      }
      const draft = readDraft(draftKeyFor(session));
      if (draft) runWithPreviewDraft(draft, () => next());
      else next();
    })().catch(next);
  });

  // ---------------------------------------------------------------------------
  // Developer routes from the site folder (routes.ts -> controllers/, middleware/, views/).
  // After Mayo's own routes and security middleware, before the theme / Astro catch-all.
  // ---------------------------------------------------------------------------
  const siteDir = getSiteDir();
  // Code-owned models from models/*.ts go through the Model Builder; destructive changes wait for --confirm.
  const syncModels = async () => {
    if (!isSystemInstalled(siteDir)) return;
    for (const line of describeModelSync(await syncModelFiles(getDatabase(), siteDir))) config.logger.warn(line);
  };
  await syncModels().catch((err: unknown) => config.logger.error({ err }, 'Syncing models/ failed'));
  let siteRouter = await loadSiteRoutes(siteDir, [csrfOriginGuard]);
  // One mounted dispatcher, so hot reload swaps the router atomically between requests.
  app.use((req, res, next) => (siteRouter ? siteRouter(req, res, next) : next()));
  if (env.NODE_ENV !== 'production') {
    watchSiteFiles(siteDir, (changed) => {
      void (async () => {
        if (changed.has('models')) await syncModels().catch((err: unknown) => config.logger.error({ err }, 'Syncing models/ failed'));
        try {
          siteRouter = await loadSiteRoutes(siteDir, [csrfOriginGuard]);
          await invalidateNoCodeRoutes();
          config.logger.info(`Reloaded developer routes (${[...changed].join(', ')} changed)`);
        } catch (err) {
          // Keep serving the last working router until the file is fixed.
          config.logger.error({ err }, 'Developer routes not reloaded; keeping the previous version');
        }
      })();
    });
  }
  // No-code routes from Admin -> Routes (F13): rebuilt on save, so developer routes above always win.
  app.use(noCodeRoutesHandler());

  // Canonical path (task 119): a public address typed with capitals, a trailing slash or doubled
  // slashes 301s to the one lowercase address, so it is not a second copy (or a 404) next to the
  // real page. After the owner's redirect rules and developer/no-code routes, whose paths may be
  // case-sensitive on purpose; before the page cache and the theme.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isReservedPath(req.path)) return next();
    const queryAt = req.originalUrl.indexOf('?');
    const target = canonicalPathRedirect(req.path, queryAt === -1 ? '' : req.originalUrl.slice(queryAt));
    if (!target) return next();
    res.redirect(301, target);
  });

  // ---------------------------------------------------------------------------
  // Astro SSR Middleware (Fall-through for public routes)
  // Mounts @astrojs/node middleware handler when built (dist/client/server/entry.mjs)
  // ---------------------------------------------------------------------------
  try {
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const astroEntryPath = join(PACKAGE_DIR, 'dist', 'client', 'server', 'entry.mjs');
    const astroClientDir = join(PACKAGE_DIR, 'dist', 'client', 'client');

    if (existsSync(astroEntryPath)) {
      if (existsSync(astroClientDir)) {
        app.use(express.static(astroClientDir, { setHeaders: immutableWhenHashed }));
      }
      const { handler: ssrHandler } = (await import(pathToFileURL(astroEntryPath).href)) as {
        handler: (req: Request, res: Response, next: NextFunction) => void;
      };

      if (process.env.NODE_ENV === 'development') {
        const baseDir = getSiteDir();
        const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
        const { db } = getDatabase(dbPath);
        app.locals.stopThemeLiveReload = startThemeLiveReload(app, db, config.logger);
      }

      // Tier 1 In-Memory LRU Route Cache for public GET HTML pages (TASK-505)
      app.use((req: Request, res: Response, next: NextFunction) => {
        const sessionCookie = (req.cookies as Record<string, string> | undefined)?.[getSessionCookieName()];
        // A visitor holding a post-unlock cookie may be shown a body nobody else may see: never read or store the cache for them.
        const hasPostUnlock = (req.headers.cookie ?? '').includes('mayo_pw_');
        if (req.method !== 'GET' || req.path.startsWith('/_astro') || Boolean(sessionCookie) || hasPostUnlock) {
          next();
          return;
        }

        // Only cache URLs whose query uses known params; otherwise `/?x=1`, `/?x=2`, …
        // would each create an entry and evict real pages from the LRU.
        const baseKey = buildPublicCacheKey(req.path, req.query as Record<string, unknown>);
        // One copy per cookie choice: a consent banner shows only to visitors who have not chosen yet.
        const consent = currentConsent();
        const cacheKey = baseKey !== null && consent ? `${baseKey}#consent=${consent}` : baseKey;
        if (cacheKey === null) {
          next();
          return;
        }
        const sendCached = (): boolean => {
          const cached = publicRouteCache.get(cacheKey);
          if (!cached) return false;
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('Cache-Control', 'public, s-maxage=600');
          res.status(cached.statusCode).type(cached.contentType).send(cached.html);
          return true;
        };
        if (sendCached()) return;

        // Many visitors on one missing page: the first renders it, the others wait (at most 10 s) and get its copy.
        const render = (finishRender: (() => void) | null): void => {
          if (finishRender) res.once('close', finishRender);
          const toBuffer = (chunk: unknown): Buffer => {
            if (Buffer.isBuffer(chunk)) return chunk;
            if (chunk instanceof Uint8Array) return Buffer.from(chunk);
            return Buffer.from(String(chunk));
          };

          const chunks: Buffer[] = [];
          const origWrite = res.write.bind(res);
          const origEnd = res.end.bind(res);

          res.write = ((chunk: unknown, ...args: unknown[]) => {
            if (chunk) {
              chunks.push(toBuffer(chunk));
            }
            return (origWrite as (...a: unknown[]) => boolean)(chunk, ...args);
          }) as typeof res.write;

          res.end = ((chunk?: unknown, ...args: unknown[]) => {
            if (chunk && typeof chunk !== 'function') {
              chunks.push(toBuffer(chunk));
            }
            const contentType = String(res.getHeader('content-type') ?? '');
            const cc = String(res.getHeader('cache-control') ?? '');
            if (
              res.statusCode === 200 &&
              contentType.includes('text/html') &&
              !cc.includes('no-store') &&
              !cc.includes('private') &&
              chunks.length > 0
            ) {
              publicRouteCache.set(cacheKey, {
                html: Buffer.concat(chunks).toString('utf8'),
                statusCode: 200,
                contentType: 'text/html; charset=utf-8',
              });
            }
            return (origEnd as (...a: unknown[]) => Response)(chunk, ...args);
          }) as typeof res.end;

          res.setHeader('X-Cache', 'MISS');
          next();
        };
        const firstRender = publicRouteCache.startRender(cacheKey);
        if (firstRender) {
          render(firstRender);
          return;
        }
        void publicRouteCache.waitForRender(cacheKey, 10_000).then(() => {
          if (res.headersSent || res.writableEnded || res.destroyed || sendCached()) return;
          render(publicRouteCache.startRender(cacheKey));
        });
      });

      // Custom Uploaded Theme Dispatcher (falls through to built-in Astro SSR if 'default')
      app.use((req: Request, res: Response, next: NextFunction) => {
        const baseDir = getSiteDir();
        const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
        const { db } = getDatabase(dbPath);
        void handleCustomThemeRequest(db, req, res, next).catch(next);
      });

      app.use(ssrHandler);
      config.logger.info('Astro SSR middleware mounted from dist/client/server/entry.mjs');
    }
  } catch (err) {
    config.logger.warn({ err }, 'Astro SSR build not found; using placeholder public handler');
  }

  app.use((_req: Request, res: Response, next: NextFunction) => {
    // Don't interfere with API routes or admin that already responded
    if (res.headersSent) {
      next();
      return;
    }

    // The public site is not built: say so with 503, never a 200 page for every address.
    res.status(503).set('Retry-After', '60').send(getPublicPageHTML());
  });

  // ---------------------------------------------------------------------------
  // Global Error Handler (must be last middleware)
  // ---------------------------------------------------------------------------
  app.use(globalErrorHandler(config.logger));

  return app;
}

/**
 * Placeholder HTML for the setup page (until TASK-105 React wizard)
 */
function getSetupPageHTML(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Setup — mayo</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
      background: #0f172a; color: #e2e8f0;
      min-height: 100vh; display: flex; align-items: center; justify-content: center;
    }
    .wizard {
      max-width: 540px; width: 100%; padding: 2.5rem;
      background: #1e293b; border-radius: 1rem;
      border: 1px solid #334155; box-shadow: 0 25px 50px -12px rgba(0,0,0,.5);
      text-align: center;
    }
    .logo { font-size: 3rem; margin-bottom: 1rem; }
    h1 { font-size: 1.75rem; margin-bottom: .5rem; font-weight: 700; }
    .subtitle { color: #94a3b8; margin-bottom: 2rem; line-height: 1.6; }
    .steps { display: flex; justify-content: center; gap: .5rem; margin-bottom: 2rem; }
    .step {
      width: 2.5rem; height: 2.5rem; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-weight: 600; font-size: .875rem; background: #334155; color: #94a3b8;
    }
    .step.active { background: #3b82f6; color: #fff; }
    .info {
      background: #0f172a; border: 1px solid #334155; border-radius: .5rem;
      padding: 1.25rem; margin-bottom: 1.5rem; text-align: left;
      font-size: .875rem; line-height: 1.6;
    }
    .info code { background: #1e293b; padding: 2px 6px; border-radius: 4px; font-size: .8125rem; }
    .badge {
      display: inline-block; background: #22c55e22; color: #22c55e;
      padding: .25rem .75rem; border-radius: 1rem; font-size: .75rem; font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="wizard">
    <div class="logo">🚀</div>
    <h1>Welcome to mayo</h1>
    <p class="subtitle">Your server is running! The interactive setup wizard<br/>will be available after TASK-105 is implemented.</p>
    <div class="steps">
      <div class="step active">1</div><div class="step">2</div><div class="step">3</div><div class="step">4</div><div class="step">5</div>
    </div>
    <div class="info">
      <strong>Server Status</strong><br/>
      ✅ Express.js server: <code>Running</code><br/>
      ✅ Middleware pipeline: <code>Active</code><br/>
      ⏳ Database: <code>Pending TASK-102</code><br/>
      ⏳ Setup API: <code>Pending TASK-104</code><br/>
      ⏳ Setup UI: <code>Pending TASK-105</code>
    </div>
    <div class="badge">Phase 1 — Foundation</div>
  </div>
</body>
</html>`;
}

/**
 * Placeholder HTML for public pages (until TASK-501 Astro SSR)
 */
function getPublicPageHTML(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>mayo</title>
  <style>
    body {
      font-family: system-ui, -apple-system, sans-serif;
      display: flex; align-items: center; justify-content: center;
      min-height: 100vh; margin: 0; background: #0f172a; color: #e2e8f0;
    }
    .container { text-align: center; max-width: 480px; }
    h1 { font-size: 2rem; margin-bottom: .5rem; }
    p { color: #94a3b8; }
    code { background: #1e293b; padding: 2px 8px; border-radius: 4px; font-size: .875rem; }
  </style>
</head>
<body>
  <div class="container">
    <h1>🚀 mayo</h1>
    <p>Server is running, but the public site is not built yet.</p>
    <p>Visit <code>/setup</code> to begin installation or <code>/admin</code> for the dashboard.</p>
  </div>
</body>
</html>`;
}
