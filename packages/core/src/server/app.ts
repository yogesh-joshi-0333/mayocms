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
import { createRateLimiter, parseTrustProxy, createPolicyLimiter } from './middleware/rate-limit.js';
import { feedSearchQuery, legacyWordPressTarget, robotsTxt, tdmRepDocument, nodeInfoDiscoveryDocument, nodeInfoDocument, parseWebFingerResource, webFingerDocument, isLegacyEditorDiscoveryPath, isAuthDiscoveryPath, SERVICE_DISCOVERY_PATHS, NO_VARY_SEARCH, aiTxt, isBlockedAiCrawler, apiCatalogDocument, browserConfigXml, contentSignal, feedAliasTarget, feedLinkHeader, hostMetaDocument, hostMetaXrd, offlinePageHtml, pagedPathRedirect, parseFeedPage, passkeyEndpointsDocument, publicDiscoveryLinkHeader, safeIconRedirect, serviceWorkerRegisterScript, serviceWorkerScript, speculationRules } from '../shared/seo.js';
import { areAiCrawlersAllowed, blockedAiCrawlers, isIndexingAllowed } from './services/content/search-visibility.js';
import { EMBED_FRAME_SOURCES } from './services/content/embeds.js';
import { fireHook } from './services/plugins/core-hooks.js';
import { ensurePaymentPermission, startPaymentDelivery } from './services/payments/payment-service.js';
import { servePluginAsset } from './services/plugins/plugin-assets.js';
import { serveCart, servePagePart } from './routes/page-parts.js';
import { existsSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compressionMiddleware } from './middleware/compression.js';

import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { corsDecision, normalizeCorsOrigin, parseCorsOrigins, type CorsProfiles } from './http/cors-profiles.js';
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
import { mustEnrolMfa } from './services/auth/mfa-policy.js';
import { draftKeyFor, readDraft, runWithPreviewDraft } from './services/themes/customizer-preview.js';
import { getSiteDir, getUploadsDir, PACKAGE_DIR } from './config/paths.js';
import { cronSecretOk, cronThrottled, noteBadCronTry, runCronCycle, MIN_CRON_SECRET_LENGTH } from './services/jobs/cron-endpoint.js';
import { metricsTokenOk, renderMetrics, MIN_METRICS_TOKEN_LENGTH } from './services/system/metrics.js';
import { isSystemInstalled, restoreInstalledMarker } from './services/installer/health-check.js';
import { ensureSetupToken, setupTokenIsHashOnly } from './services/installer/setup-token.js';
import { publicRouteCache } from './services/cache/route-cache.js';
import { etagMatches, etagOfHtml, answerNotModified } from './http/etag.js';
import { publicPathMiddleware } from './services/content/i18n-service.js';
import { CONSENT_PATH, CONSENT_SCRIPT_PATH, consentCategoriesFromCookieHeader, consentFromCookieHeader, consentMiddleware, consentRoute, consentScript, currentConsent, currentConsentCategories } from './services/plugins/consent.js';
import { llmsTxt } from './services/content/llms.js';
import { discoverableAuthor, nodeInfoUsage } from './services/content/identity-discovery.js';
import { sendPublicText } from './services/cache/conditional.js';
import { apiEtagMiddleware } from './middleware/api-etag.js';
import { pageViewMiddleware } from './services/plugins/page-view.js';
import { getDatabase } from './db/client.js';
import { getHealthReport, getMayoVersion } from './services/system/system-info.js';
import { assistantKeyWithoutSecret } from './services/ai/assistant-config.js';
import { SECRET_KEY_HELP } from './services/ai/secret-box.js';
import { newsSitemapXml, sitemapXml, sitemapTxt } from './services/content/sitemap.js';
import { notFoundSuggestions } from './services/content/not-found-suggestions.js';
import { escapeHtml } from './services/content/tiptap-html.js';
import { llmsFullText } from './services/content/llms-full.js';
import { cacheTagsForPath, publicCacheSMaxAge } from './services/cache/public-cache-settings.js';
import { feedDocument, type FeedFormat, type FeedScope, parseFeedLimit, commentsFeedDocument, type CommentsFeedScope } from './services/content/feed.js';
import { humansTxt, oEmbedDocument, oEmbedXml, openSearchXml, sitemapXsl, webManifest } from './services/content/discovery.js';
import { getPublicSiteSettings, getArchivePostType, getPublishedPostBySlug } from './services/content/public-content-service.js';
import { opmlXml } from './services/content/opml.js';
import { markdownCanonicalPath, markdownDocument, markdownPath } from './services/content/markdown-export.js';
import { authorVCardDocument } from './services/content/author-vcard.js';
import { pluginPageOwner } from './services/plugins/plugin-pages.js';
import { newVisitorValue, usesVisitor, visitorCookie, VISITOR_COOKIE } from './services/plugins/plugin-visitor.js';
import { invalidateRedirectCache, isReservedPath, matchAndRecordRedirect, recordNotFound } from './services/content/redirect-service.js';
import { canonicalHostRedirect, canonicalPathRedirect } from './services/content/canonical-url.js';
import { resolveWpAliasTarget, wpAliasFromQuery } from './services/content/wp-alias.js';
import { ensureActiveThemeBuild, handleCustomThemeRequest } from './services/themes/theme-service.js';
import { startThemeLiveReload } from './services/themes/live-reload.js';
import { registerBuiltinJobHandlers } from './services/jobs/builtin-jobs.js';
import { registerWebhookEventBridge } from './services/webhooks/webhook-service.js';
import { loadSiteRoutes, watchSiteFiles } from './site-app.js';
import { invalidateNoCodeRoutes, listNoCodeRoutes, noCodeRoutesHandler } from './services/routes/no-code-routes.js';
import { currentRoutedPage } from './services/routes/themed-page.js';
import { describeModelSync, syncModelFiles } from './services/schema/model-files.js';
import { mediaCspSource } from './services/media/storage-provider.js';
import { uploadResponseHeaders } from './services/media/upload-headers.js';
import { API_VERSION } from './http/api-version.js';

import { OPENAPI_FILE, renderApiExplorer, type OpenApiDoc } from './http/openapi.js';
import { allowedMethodsFor, templatesFromOpenApi, type RouteTemplate } from './http/method-not-allowed.js';
import { mergePluginOpenApi } from './services/plugins/plugin-openapi.js';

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

  // Privacy: this site needs no camera, microphone, location or sensors, and opts out of
  // interest-based advertising cohorts. Payment stays same-site for checkout plugins;
  // fullscreen/autoplay stay same-site for embeds the visitor chose to load.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(self), usb=(), serial=(), bluetooth=(), ' +
        'accelerometer=(), gyroscope=(), magnetometer=(), interest-cohort=(), browsing-topics=(), ' +
        'fullscreen=(self), autoplay=(self)'
    );
    res.setHeader('Origin-Agent-Cluster', '?1');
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
  app.get('/.well-known/security.txt', (req: Request, res: Response) => {
    const expires = new Date(Math.floor(Date.now() / 86400000) * 86400000 + 180 * 86400000).toISOString();
    sendPublicText(req, res,
        `Contact: https://github.com/yogesh-joshi-0333/mayocms/security/advisories/new\nExpires: ${expires}\nPolicy: https://github.com/yogesh-joshi-0333/mayocms/blob/main/SECURITY.md\nPreferred-Languages: en\nCanonical: ${getEnvConfig().SITE_URL.replace(/\/+$/, '')}/.well-known/security.txt\n`, { contentType: 'text/plain', maxAgeSeconds: 86400 });
  });

  // API catalog (RFC 9727): tools find the API description, docs and status from the site address alone.
  app.get('/.well-known/api-catalog', (_req: Request, res: Response) => {
    res
      .type('application/linkset+json')
      .set('Cache-Control', 'public, max-age=3600')
      .send(JSON.stringify(apiCatalogDocument(getEnvConfig().SITE_URL)));
  });

  // W3C passkey endpoints: where a signed-in user adds or manages a passkey (the account
  // page). Description only, no user data, so it answers before install like security.txt.
  app.get('/.well-known/passkey-endpoints', (_req: Request, res: Response) => {
    res.set('Cache-Control', 'public, max-age=3600').json(passkeyEndpointsDocument(getEnvConfig().SITE_URL));
  });

  // Host-meta (RFC 6415): where this site's WebFinger endpoint lives, for a client
  // that only knows the site address. Description only, answered before install too.
  app.get('/.well-known/host-meta', (_req: Request, res: Response) => {
    res
      .type('application/xrd+xml')
      .set('Cache-Control', 'public, max-age=3600')
      .set('Access-Control-Allow-Origin', '*')
      .send(hostMetaXrd(getEnvConfig().SITE_URL));
  });
  app.get('/.well-known/host-meta.json', (_req: Request, res: Response) => {
    res
      .type('application/jrd+json')
      .set('Cache-Control', 'public, max-age=3600')
      .set('Access-Control-Allow-Origin', '*')
      .send(JSON.stringify(hostMetaDocument(getEnvConfig().SITE_URL)));
  });

  // OAuth/OpenID Connect discovery: Mayo runs no authorization server (its own
  // sessions and application passwords), so probing clients get a plain
  // machine-readable 404 instead of a themed page. A posted body is never read.
  app.all(
    [
      '/.well-known/openid-configuration',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource',
      /^\/\.well-known\/oauth-(?:authorization-server|protected-resource)\/.+$/i,
    ],
    (req: Request, res: Response, next: NextFunction) => {
      if (!isAuthDiscoveryPath(req.path)) {
        next();
        return;
      }
      res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'public, max-age=3600');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.set('Allow', 'GET, HEAD').status(405).json({
          error: 'method_not_allowed',
          error_description: 'This site has no OAuth or OpenID Connect authorization server.',
        });
        return;
      }
      res.status(404).json({
        error: 'not_found',
        error_description: 'This site has no OAuth or OpenID Connect authorization server.',
      });
    }
  );

  // Calendar/contacts/mail discovery (RFC 6764, RFC 8620): Mayo runs no such service, so
  // a probing client (PROPFIND included) gets a machine-readable 404, never a themed page.
  // The request body is never read. Other /.well-known/ addresses stay the site's own.
  app.all([...SERVICE_DISCOVERY_PATHS], (_req: Request, res: Response) => {
    res
      .status(404)
      .set('Cache-Control', 'public, max-age=3600')
      .set('X-Robots-Tag', 'noindex')
      .json({ error: 'not_found', error_description: 'This site runs no calendar, contacts or mail service.' });
  });

  // CORS — explicit localhost allowlist in development, configurable via CORS_ORIGIN in production
  const corsOrigins = (): string[] => getEnvConfig().CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
  const devOrigins = [
    'http://localhost:4444',
    'http://127.0.0.1:4444',
    'http://localhost:4321',
    'http://localhost:5173',
  ];
  const corsProfiles = (): CorsProfiles => {
    const config = getEnvConfig();
    const admin = parseCorsOrigins(config.CORS_ORIGIN).origins;
    return {
      admin: env.NODE_ENV === 'production' ? admin : [...new Set([...devOrigins, ...admin])],
      public: parseCorsOrigins(config.CORS_PUBLIC_ORIGIN).origins,
    };
  };
  app.use(
    cors((req, done) => {
      const origin = req.headers.origin;
      // A preflight is judged by the method it asks for, so a public origin gets no write preflight.
      const method = req.method === 'OPTIONS' ? (req.headers['access-control-request-method'] ?? 'OPTIONS') : req.method;
      const decision = corsDecision(corsProfiles(), origin, method);
      done(null, {
        origin: decision && origin ? [origin] : false,
        credentials: decision?.credentials ?? false,
        ...(decision?.profile === 'public' ? { methods: ['GET', 'HEAD', 'OPTIONS'] } : {}),
      });
    })
  );

  // Parse cookies (session tokens)
  app.use(cookieParser());

  // Brotli/gzip for text answers (HTML, JSON, CSS, JavaScript); built in, no extra package.
  app.use(compressionMiddleware());

  // Only the admin CORS profile is trusted by the CSRF guard; a public-profile origin never is.
  const normalizeOrigin = normalizeCorsOrigin;
  const allowedCorsOrigins = () => new Set(corsProfiles().admin);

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
        for (const allowed of corsProfiles().admin) {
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
    if (!token || token.length < MIN_METRICS_TOKEN_LENGTH) return void res.status(404).end();
    if (!metricsTokenOk(req.headers.authorization, token)) return void res.set('WWW-Authenticate', 'Bearer').status(401).end();
    const { getMaintenanceState } = await import('./services/system/maintenance.js');
    const { getJobsPauseState } = await import('./services/jobs/job-pause.js');
    const siteDir = getSiteDir();
    res.set('Cache-Control', 'no-store').type('text/plain; version=0.0.4').send(await renderMetrics(getDatabase().db, getMayoVersion(), Date.now(), {
      maintenanceActive: getMaintenanceState(siteDir).active,
      jobsPaused: getJobsPauseState(siteDir).paused,
    }));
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
  app.get('/favicon.ico', async (_req: Request, res: Response) => {
    // Browsers and crawlers ask for /favicon.ico whatever the head says: send
    // them to the owner's configured icon when there is one.
    try {
      if (isSystemInstalled(getSiteDir())) {
        const site = await getPublicSiteSettings();
        const icon = site.faviconUrl || site.logoUrl;
        if (icon && /^\/(?!\/)[^\s\\<>"]*$/.test(icon)) {
          res.redirect(302, icon);
          return;
        }
        if (icon && /^https:\/\/[^\s<>"]+$/.test(icon)) {
          res.redirect(302, icon);
          return;
        }
      }
    } catch {
      // Not installed or unreadable settings: the plain 204 below.
    }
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
  // lock the owner out. Reserved is not exempt by itself: search, sign-in and the discovery
  // documents are public addresses and move like any page; per-visitor (/account, preview) and
  // operator (health, metrics, well-known discovery) addresses stay exempt.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const publicReserved =
      /^\/(?:search|login|register|robots\.txt|llms(?:-full)?\.txt|ai\.txt|humans\.txt|opensearch\.xml|manifest\.webmanifest|offline|sitemap(?:-[^/]+)?\.(?:xml(?:\.gz)?|txt)|feed\.(?:xml|atom|json)|(?:category|tag|author|search|\d{4}(?:\/\d{2}(?:\/\d{2})?)?|page|[^/]+(?:\/[^/]+)?\/comments|comments|[^/]+)\/feed\.(?:xml|atom|json)|author\/[^/]+\.vcf|(?:[^/]+\/)?[^/]+\.md)$/i.test(req.path);
    if (isReservedPath(req.path) && !publicReserved) return next();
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
  // The visitor's choice for browser code (`window.mayoConsent`); per-visitor, never shared-cached.
  app.get(CONSENT_SCRIPT_PATH, (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.type('application/javascript').send(consentScript(consentFromCookieHeader(req.headers.cookie), consentCategoriesFromCookieHeader(req.headers.cookie)));
  });
  // ETag/304 on JSON API answers (task 122); must wrap the routers mounted below.
  app.use(apiEtagMiddleware());
  // OpenAPI 3.1 description of /api/v1 (generated, committed, drift-checked by a test). Public, read-only.
  const servedOpenApi = (): OpenApiDoc => mergePluginOpenApi(JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as OpenApiDoc);
  const sendOpenApi = (req: Request, res: Response): void => {
    try {
      const doc = servedOpenApi();
      if (answerNotModified(req, res, doc)) return;
      res.set('Link', '</.well-known/api-catalog>; rel="api-catalog"').type('application/json').send(JSON.stringify(doc));
    } catch {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'OpenAPI description is not available' } });
    }
  };
  app.get('/api/openapi.json', sendOpenApi);
  app.get('/api/v1/openapi.json', sendOpenApi);
  // Offline API explorer: one static page built from the same file, no outside assets.
  app.get('/api/docs', (_req, res) => {
    try {
      res.set('Link', '</.well-known/api-catalog>; rel="api-catalog"').type('html').send(renderApiExplorer(JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'))));
    } catch {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'OpenAPI description is not available' } });
    }
  });
  // Public discovery documents (OpenSearch, manifest, humans.txt, oEmbed): settings-only,
  // no personal data, cacheable for an hour. oEmbed also answers at the WordPress-shaped
  // address, so it is registered before the /wp-json mount below swallows it.
  const discoveryCache = 'public, max-age=3600';
  app.get('/opensearch.xml', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      res.type('application/opensearchdescription+xml').set('Cache-Control', discoveryCache)
        .send(openSearchXml(getEnvConfig().SITE_URL, site.siteTitle, site.siteTagline, site.faviconUrl));
    } catch (err) { next(err); }
  });
  app.get('/manifest.webmanifest', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      res.type('application/manifest+json').set('Cache-Control', discoveryCache)
        .send(JSON.stringify(webManifest(getEnvConfig().SITE_URL, site)));
    } catch (err) { next(err); }
  });
  app.get('/humans.txt', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      res.type('text/plain').set('Cache-Control', discoveryCache)
        .send(humansTxt(getEnvConfig().SITE_URL, site.siteTitle, site.siteTagline));
    } catch (err) { next(err); }
  });
  app.get('/sitemap.xsl', (_req: Request, res: Response) => {
    res.type('text/xsl').set('Cache-Control', 'public, max-age=86400').send(sitemapXsl());
  });
  const oEmbedHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';
      if (format !== 'json' && format !== 'xml') {
        res.status(501).json({ success: false, error: { code: 'NOT_IMPLEMENTED', message: 'oEmbed format must be json or xml.' } });
        return;
      }
      const site = await getPublicSiteSettings();
      const body = await oEmbedDocument(
        getEnvConfig().SITE_URL,
        site.siteTitle,
        typeof req.query.url === 'string' ? req.query.url : null,
        `${req.protocol}://${req.get('host') ?? ''}`
      );
      if (!body) {
        res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'No public page at that address.' } });
        return;
      }
      res.set('Cache-Control', discoveryCache);
      if (format === 'xml') res.type('text/xml').send(oEmbedXml(body));
      else res.type('application/json+oembed').send(JSON.stringify(body));
    } catch (err) { next(err); }
  };
  app.get('/oembed', createRateLimiter({ name: 'oembed', max: () => 120, windowMs: 60_000 }), oEmbedHandler);
  app.get('/wp-json/oembed/1.0/embed', createRateLimiter({ name: 'oembed', max: () => 120, windowMs: 60_000 }), oEmbedHandler);
  // Windows pinned-site tile config: site icon + colour from settings, cacheable for an hour.
  app.get('/browserconfig.xml', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      res
        .type('application/xml')
        .set('Cache-Control', 'public, max-age=3600')
        .send(browserConfigXml(getEnvConfig().SITE_URL, site.faviconUrl || site.logoUrl, site.primaryColor));
    } catch (err) {
      next(err);
    }
  });
  app.use('/api/v1', auditActions, apiRouter());
  app.use('/wp-json', auditActions, wpJsonRouter());
  // An unknown API address answers in the API's own format, not with the site's HTML 404 page.
  // A known address with the wrong method is 405 with an Allow header (QA5),
  // read from the committed OpenAPI inventory (loaded once, lazily).
  let apiTemplates: RouteTemplate[] | null = null;
  app.use('/api/v1', (req, res) => {
    if (apiTemplates === null) {
      try {
        apiTemplates = templatesFromOpenApi(JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')));
      } catch {
        apiTemplates = [];
      }
    }
    const allowed = allowedMethodsFor(apiTemplates, req.method, req.originalUrl.split('?')[0] ?? req.path);
    if (allowed) {
      res.set('Allow', allowed.join(', ')).status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: `This address does not accept ${req.method}. Allowed: ${allowed.join(', ')}.`, httpStatus: 405 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'There is no API endpoint at this address.', httpStatus: 404 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });
  app.use('/wp-json', (_req, res) => {
    res.status(404).json({ code: 'rest_no_route', message: 'No route was found matching the URL and request method.', data: { status: 404 } });
  });
  // Load the no-code GET paths first, so a plugin page claiming one is refused at activation
  // instead of being silently shadowed (no-code routes are served before plugin pages).
  if (isSystemInstalled(getSiteDir())) await listNoCodeRoutes(getDatabase()).catch(() => []);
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
  void pluginEngine.hooks.emit('init', { version: getMayoVersion() });
  void pluginEngine.hooks.emit('rest_api_init', { namespaces: ['mayo/v1', 'wp/v2'] });

  // ---------------------------------------------------------------------------
  // SEO Endpoints: /robots.txt & /sitemap.xml
  // ---------------------------------------------------------------------------
  // Feeds: the site, one category, tag or author, one date period and one search —
  // each as RSS, Atom and JSON Feed (task 117). Feed documents themselves stay out
  // of search indexes; the posts they name are what should be found.
  const sendFeed = async (req: Request, res: Response, format: FeedFormat, scope: FeedScope, cacheKey: string, selfPath: string, page = 1, limit?: number): Promise<void> => {
    const site = await getPublicSiteSettings();
    const body = await publicRouteCache.cachedText(cacheKey, () =>
      feedDocument(getEnvConfig().SITE_URL.replace(/\/+$/, ''), site.siteTitle, site.siteTagline, format, scope, selfPath, page, { limit, imageUrl: site.logoUrl, iconUrl: site.faviconUrl })
    );
    if (body === null) {
      res.status(404).set('X-Robots-Tag', 'noindex, follow').type('text/plain').send('Not found');
      return;
    }
    res.set('X-Robots-Tag', 'noindex, follow');
    sendPublicText(req, res, body, { contentType: format === 'rss' ? 'application/rss+xml' : format === 'atom' ? 'application/atom+xml' : 'application/feed+json' });
  };
  const feedFormat = (ext: string): FeedFormat => (ext === 'xml' ? 'rss' : (ext as FeedFormat));
  app.get(/^\/(?:feed\.(xml|atom|json)|(category|tag|author)\/([^/]+)\/feed\.(xml|atom|json))$/, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ext = (req.params[0] ?? req.params[3]) as string;
      let slug = req.params[2] ?? '';
      try { slug = decodeURIComponent(slug); } catch { /* keep the raw segment; it simply will not match */ }
      const scope: FeedScope =
        req.params[1] === undefined
          ? { kind: 'site' }
          : req.params[1] === 'author'
            ? { kind: 'author', username: slug }
            : { kind: 'term', taxonomy: req.params[1] === 'category' ? 'category' : 'post_tag', slug };
      const limit = parseFeedLimit(req.query.limit);
      if (limit === null) {
        res.status(400).type('text/plain').send('limit must be a whole number of items, 1 or more');
        return;
      }
      const page = parseFeedPage(req.query.page);
      if (page === null) {
        res.status(400).type('text/plain').send('Bad page');
        return;
      }
      await sendFeed(req, res, feedFormat(ext), scope, `xml:feed:${req.path}?page=${page}&limit=${limit ?? ''}`, req.path, page, limit);
    } catch (err) {
      next(err);
    }
  });

  app.get(/^\/([^/]+)\/feed\.(xml|atom|json)$/, async (req: Request, res: Response, next: NextFunction) => {
    try {
      let slug = req.params[0] ?? '';
      try { slug = decodeURIComponent(slug); } catch { /* keep raw */ }
      if (['category', 'tag', 'author', 'search', 'comments'].includes(slug) || /^\d{4}$/.test(slug)) { next(); return; }
      const page = parseFeedPage(req.query.page);
      if (page === null) { res.status(400).type('text/plain').send('Bad page'); return; }
      await sendFeed(req, res, feedFormat(req.params[1]!), { kind: 'type', postTypeSlug: slug }, `xml:feed:${req.path}?page=${page}`, req.path, page);
    } catch (err) { next(err); }
  });
  app.get(
    /^\/(?:comments\/(feed\.(?:xml|atom|json))|([^/]+)\/comments\/(feed\.(?:xml|atom|json))|([^/]+)\/([^/]+)\/comments\/(feed\.(?:xml|atom|json)))$/,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const file = (req.params[0] ?? req.params[2] ?? req.params[5]) as string;
        const ext = file.split('.')[1] as string;
        const format: FeedFormat = ext === 'xml' ? 'rss' : (ext as FeedFormat);
        const decode = (value: string | undefined) => { if (!value) return ''; try { return decodeURIComponent(value); } catch { return value; } };
        const scope: CommentsFeedScope = req.params[0] !== undefined ? { kind: 'site' } : req.params[1] !== undefined ? { kind: 'post', postTypeSlug: 'page', slug: decode(req.params[1]) } : { kind: 'post', postTypeSlug: decode(req.params[3]), slug: decode(req.params[4]) };
        const site = await getPublicSiteSettings();
        const body = await publicRouteCache.cachedText(`xml:feed:${req.path}`, () => commentsFeedDocument(getEnvConfig().SITE_URL.replace(/\/+$/, ''), site.siteTitle, format, scope, req.path));
        if (body === null) { res.status(404).set('X-Robots-Tag', 'noindex, follow').type('text/plain').send('Not found'); return; }
        res.set('X-Robots-Tag', 'noindex, follow');
        sendPublicText(req, res, body, { contentType: format === 'rss' ? 'application/rss+xml' : format === 'atom' ? 'application/atom+xml' : 'application/feed+json' });
      } catch (err) { next(err); }
    }
  );
  // Date archive feeds: a valid period with no posts is an empty feed, an impossible one 404s.
  app.get(/^\/(\d{4})(?:\/(\d{2})(?:\/(\d{2}))?)?\/feed\.(xml|atom|json)$/, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope: FeedScope = { kind: 'date', year: req.params[0]!, month: req.params[1], day: req.params[2] };
      await sendFeed(req, res, feedFormat(req.params[3]!), scope, `xml:feed:${req.path}`, req.path);
    } catch (err) {
      next(err);
    }
  });
  // Search feeds run the search query, so they share the search page's rate limit.
  app.get(
    /^\/search\/feed\.(xml|atom|json)$/,
    createRateLimiter({ name: 'search', max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const query = feedSearchQuery(req.query.q ?? req.query.s);
        if (!query) {
          res.status(400).type('text/plain').send('Give a search word: /search/feed.xml?q=…');
          return;
        }
        const selfPath = `${req.path}?q=${encodeURIComponent(query)}`;
        await sendFeed(req, res, feedFormat(req.params[0]!), { kind: 'search', query }, `xml:feed:search:${req.params[0]}:${query}`, selfPath);
      } catch (err) {
        next(err);
      }
    }
  );
  // An author's public contact card (vCard): name and addresses, never an email.
  app.get(/^\/author\/([^/]+)\.vcf$/, async (req: Request, res: Response, next: NextFunction) => {
    try {
      let username = req.params[0] ?? '';
      try { username = decodeURIComponent(username); } catch { /* keep the raw segment; it simply will not match */ }
      const site = await getPublicSiteSettings();
      const card = await authorVCardDocument(getEnvConfig().SITE_URL.replace(/\/+$/, ''), site.siteTitle, username);
      if (card === null) {
        res.status(404).set('X-Robots-Tag', 'noindex, follow').type('text/plain').send('Not found');
        return;
      }
      const fileName = /^[A-Za-z0-9._-]+$/.test(username) ? `${username}.vcf` : 'author.vcf';
      res
        .set('X-Robots-Tag', 'noindex, follow')
        .set('Cache-Control', 'public, max-age=300')
        .set('Content-Disposition', `attachment; filename="${fileName}"`)
        .type('text/vcard; charset=utf-8')
        .send(card);
    } catch (err) {
      next(err);
    }
  });
  // Legacy WordPress addresses on a migrated site: old feeds, signup, blogroll and
  // migrated uploads redirect to Mayo's own; cron/trackback/mail/comment-posting
  // endpoints Mayo does not run say so. A posted body is never read.
  app.all(
    [
      '/index.php', '/wp-rss.php', '/wp-rss2.php', '/wp-feed.php', '/wp-rdf.php', '/wp-atom.php',
      '/wp-links-opml.php', '/wp-signup.php', '/wp-activate.php', '/wp-cron.php', '/wp-trackback.php',
      '/wp-mail.php', '/wp-comments-post.php', /^\/wp-content\/uploads\/.+$/i,
    ],
    (req: Request, res: Response, next: NextFunction) => {
      const search = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      const answer = legacyWordPressTarget(req.path, search);
      if (!answer) {
        next();
        return;
      }
      if ('location' in answer) {
        const readOnly = !['/wp-signup.php', '/wp-activate.php'].includes(req.path.toLowerCase());
        if (readOnly && req.method !== 'GET' && req.method !== 'HEAD') {
          res.status(405).set('Allow', 'GET, HEAD').type('text/plain').send('Method not allowed');
          return;
        }
        res.redirect(answer.status, answer.location);
        return;
      }
      res.status(answer.status).set('X-Robots-Tag', 'noindex, follow').type('text/plain').send(answer.message);
    }
  );

  // The search page runs the same query as the search API, so it shares the API's limit (also under a language prefix).
  // Search results are for the visitor who asked, never for an index (robots.txt says so too).
  app.use(/^(?:\/[a-z]{2,3}(?:-[a-z0-9]{2,8})?)?\/search\/?$/i, (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD') res.setHeader('X-Robots-Tag', 'noindex, follow');
    next();
  });
  app.get(/^(?:\/[a-z]{2,3}(?:-[a-z0-9]{2,8})?)?\/search\/?$/i, createRateLimiter({ name: 'search', max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 }));

  // Public-page headers. Indexing switched off in Settings: public pages say so too
  // (robots.txt alone is only a request). Every public page also states the use a
  // crawler may make of it (Content-Signal, mirroring robots.txt), tells caches that
  // campaign/click parameters do not change the page (No-Vary-Search), and names the
  // APIs a client can discover from any page (Link). Reserved core addresses are
  // answered by their own routes above/below and get none of these.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isReservedPath(req.path)) {
      next();
      return;
    }
    void Promise.all([isIndexingAllowed(), areAiCrawlersAllowed()]).then(([allowed, aiAllowed]) => {
      if (!allowed) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Content-Signal', contentSignal(allowed, aiAllowed));
      res.setHeader('No-Vary-Search', NO_VARY_SEARCH);
      res.append('Link', publicDiscoveryLinkHeader());
      next();
    }, next);
  });

  // Legacy editor discovery (/rsd.xml, the Windows Live Writer manifest): Mayo runs no
  // XML-RPC/desktop-editor endpoint for them to describe, so answer 410 plainly rather
  // than a document claiming one. A posted body is never read.
  app.all(['/rsd.xml', '/wlwmanifest.xml', '/wp-includes/wlwmanifest.xml'], (req: Request, res: Response) => {
    if (!isLegacyEditorDiscoveryPath(req.path)) {
      res.status(404).set('X-Robots-Tag', 'noindex').type('text/plain').send('Not found');
      return;
    }
    res.status(410).type('text/plain').setHeader('X-Robots-Tag', 'noindex').send('Gone: this site has no desktop-editor endpoint. Use /wp-json/ or /api/v1/.');
  });


  app.get('/.well-known/change-password', (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store').redirect(302, '/login?next=/account');
  });
  app.get('/.well-known/gpc.json', (_req: Request, res: Response) => {
    res.type('application/json').set('Cache-Control', 'public, max-age=86400')
      .send(JSON.stringify({ gpc: true, lastUpdate: new Date().toISOString().slice(0, 10) }));
  });
  app.get('/.well-known/tdmrep.json', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const document = tdmRepDocument(await isIndexingAllowed(), await areAiCrawlersAllowed());
      res.type('application/json').set('Cache-Control', 'public, max-age=3600').send(JSON.stringify(document));
    } catch (err) { next(err); }
  });
  app.get('/.well-known/nodeinfo', (_req: Request, res: Response) => {
    res.set('Cache-Control', 'public, max-age=300').set('Access-Control-Allow-Origin', '*')
      .json(nodeInfoDiscoveryDocument(getEnvConfig().SITE_URL));
  });
  app.get('/nodeinfo/2.1', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const [site, usage] = await Promise.all([getPublicSiteSettings(), nodeInfoUsage()]);
      res.set('Cache-Control', 'public, max-age=300').set('Access-Control-Allow-Origin', '*')
        .type('application/json; profile="http://nodeinfo.diaspora.software/ns/schema/2.1#"')
        .send(JSON.stringify(nodeInfoDocument({ version: getMayoVersion(), openRegistrations: site.registrationOpen, nodeName: site.siteTitle, nodeDescription: site.siteTagline, ...usage })));
    } catch (err) { next(err); }
  });
  app.get('/.well-known/webfinger', async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.query.resource === undefined) { res.status(400).type('text/plain').send('A resource parameter is required.'); return; }
      const siteUrl = getEnvConfig().SITE_URL;
      const username = parseWebFingerResource(req.query.resource, siteUrl);
      const author = username ? await discoverableAuthor(username) : null;
      if (!author) { res.status(404).set('X-Robots-Tag', 'noindex').type('text/plain').send('Not found'); return; }
      const doc = webFingerDocument({ siteUrl, username: author.username, avatarUrl: author.avatarUrl });
      const rels = (Array.isArray(req.query.rel) ? req.query.rel : req.query.rel ? [req.query.rel] : []).filter((rel): rel is string => typeof rel === 'string');
      if (rels.length) doc.links = doc.links.filter((link) => rels.includes(link.rel));
      res.set('Cache-Control', 'public, max-age=300').set('Access-Control-Allow-Origin', '*').type('application/jrd+json').send(JSON.stringify(doc));
    } catch (err) { next(err); }
  });
  app.get('/llms.txt', async (req: Request, res: Response, next: NextFunction) => {
    try {
      // The general switch hides the map from everyone; a crawler blocked one
      // by one (task 128) gets none either:
      // the per-crawler choice holds beyond robots.txt.
      if (!(await isIndexingAllowed()) || !(await areAiCrawlersAllowed()) || isBlockedAiCrawler(req.get('user-agent'), true, await blockedAiCrawlers())) {
        res.status(404).set('X-Robots-Tag', 'noindex, nofollow').type('text/plain').send('Not found'); return;
      }
      const site = await getPublicSiteSettings();
      const body = await publicRouteCache.cachedText('txt:llms', () => llmsTxt(getEnvConfig().SITE_URL.replace(/\/+$/, ''), site.siteTitle, site.siteTagline));
      sendPublicText(req, res, body ?? '', { contentType: 'text/plain', cacheTags: ['mayo-llms'] });
    } catch (err) { next(err); }
  });
  app.get('/llms-full.txt', async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!(await isIndexingAllowed()) || !(await areAiCrawlersAllowed()) || isBlockedAiCrawler(req.get('user-agent'), true, await blockedAiCrawlers())) {
        res.status(404).setHeader('X-Robots-Tag', 'noindex').type('text/plain').send('Not found'); return;
      }
      const body = await publicRouteCache.cachedText('xml:llms-full', () => llmsFullText(getEnvConfig().SITE_URL.replace(/\/+$/, '')), ['llms']);
      res.type('text/markdown; charset=utf-8').send(body ?? '');
    } catch (err) { next(err); }
  });
  app.get('/sitemap-news.xml', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      const xml = await publicRouteCache.cachedText('xml:sitemap-news', () => newsSitemapXml(getEnvConfig().SITE_URL.replace(/\/+$/, ''), site.siteTitle));
      res.type('application/xml').send(xml);
    } catch (err) { next(err); }
  });

  app.get('/robots.txt', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.set('X-Robots-Tag', 'noindex, follow');
      sendPublicText(req, res, robotsTxt(getEnvConfig().SITE_URL, await isIndexingAllowed(), await areAiCrawlersAllowed(), await blockedAiCrawlers()), { contentType: 'text/plain' });
    } catch (err) {
      next(err);
    }
  });

  // The sitemap names other CMSs and SEO tools guess first: one permanent hop to the
  // real sitemap (before the paged pattern below, which would
  // read "index" as a page number), so a migrated site keeps being crawled from its old address.
  app.get(['/wp-sitemap.xml', '/sitemap_index.xml', '/sitemap-index.xml'], (_req: Request, res: Response) => {
    res.set('Cache-Control', 'public, max-age=86400').redirect(301, '/sitemap.xml');
  });

  app.get(['/sitemap.xml', '/sitemap-:page.xml', '/sitemap.xml.gz', '/sitemap-:page.xml.gz'], async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = req.params.page === undefined ? undefined : Number(req.params.page);
      const xml =
        page === undefined || Number.isInteger(page)
          ? await publicRouteCache.cachedText(
              `xml:sitemap:${page ?? ''}`,
              () => sitemapXml(getEnvConfig().SITE_URL.replace(/\/+$/, ''), page),
              ['sitemap']
            )
          : null;
      if (xml === null) {
        res.status(404).set('X-Robots-Tag', 'noindex, follow').type('text/plain').send('Not found');
        return;
      }
      res.set('X-Robots-Tag', 'noindex, follow');
      if (req.path.endsWith('.gz')) {
        res.set('Cache-Control', 'public, max-age=300').type('application/gzip').send(gzipSync(xml));
        return;
      }
      sendPublicText(req, res, xml, { contentType: 'application/xml', cacheTags: ['mayo-sitemap'] });
    } catch (err) {
      next(err);
    }
  });

  // OPML feed directory: every feed a reader can subscribe to, in one importable file.
  app.get('/opml.xml', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      const xml = await publicRouteCache.cachedText('xml:opml', () =>
        opmlXml(getEnvConfig().SITE_URL.replace(/\/+$/, ''), site.siteTitle)
      );
      res.type('text/x-opml').send(xml);
    } catch (err) {
      next(err);
    }
  });

  // Speculation Rules: browsers may prefetch likely next pages (moderate eagerness).
  // The document is static; public HTML answers point at it with the header below.
  app.get('/speculation-rules.json', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('application/speculationrules+json').send(JSON.stringify(speculationRules()));
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      !isReservedPath(req.path) &&
      String(req.get('accept') ?? '').includes('text/html') &&
      !res.getHeader('Speculation-Rules')
    ) {
      res.setHeader('Speculation-Rules', '"/speculation-rules.json"');
    }
    next();
  });

  // Markdown version of a public post/page: /post/<slug>.md, /<page>.md, /<type>/<slug>.md.
  // Noindex + canonical header: the HTML page stays the one search engines list.
  app.get(/^\/(?:[^/]+\/)?[^/]+\.md$/, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = markdownPath(req.path);
      const body = parsed
        ? await publicRouteCache.cachedText(`md:${req.path}`, async () => {
            const doc = await markdownDocument(getEnvConfig().SITE_URL.replace(/\/+$/, ''), parsed.typeSlug, parsed.slug);
            return doc?.body ?? null;
          })
        : null;
      if (!body || !parsed) {
        res.status(404).set('X-Robots-Tag', 'noindex').type('text/plain').send('Not found');
        return;
      }
      res.setHeader('X-Robots-Tag', 'noindex');
      res.setHeader('Link', `<${getEnvConfig().SITE_URL.replace(/\/+$/, '')}${markdownCanonicalPath(parsed.typeSlug, parsed.slug)}>; rel="canonical"`);
      res.type('text/markdown; charset=utf-8').send(body);
    } catch (err) {
      next(err);
    }
  });

  // The AI training/use preference beside robots.txt, from the same two settings.
  app.get('/ai.txt', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      res
        .type('text/plain')
        .set('Cache-Control', 'public, max-age=3600')
        .set('X-Robots-Tag', 'noindex')
        .send(aiTxt(await isIndexingAllowed(), await areAiCrawlersAllowed(), await blockedAiCrawlers()));
    } catch (err) {
      next(err);
    }
  });

  // Offline support: a narrow service worker (offline fallback + hashed theme assets
  // only; no page or API answer is ever stored), its registration script, and the
  // fallback page itself. The worker script is never HTTP-cached, so a fixed worker
  // reaches visitors on their next visit.
  app.get('/mayo-service-worker.js', (_req: Request, res: Response) => {
    res
      .type('application/javascript')
      .set('Cache-Control', 'no-cache')
      .set('Service-Worker-Allowed', '/')
      .set('X-Robots-Tag', 'noindex')
      .send(serviceWorkerScript());
  });
  app.get('/mayo-sw-register.js', (_req: Request, res: Response) => {
    res
      .type('application/javascript')
      .set('Cache-Control', 'public, max-age=3600')
      .set('X-Robots-Tag', 'noindex')
      .send(serviceWorkerRegisterScript());
  });
  app.get('/offline', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      res
        .type('html')
        .set('Cache-Control', 'public, max-age=3600')
        .set('X-Robots-Tag', 'noindex')
        .send(offlinePageHtml(site.siteTitle, site.siteTagline));
    } catch (err) {
      next(err);
    }
  });

  // Browsers and phones ask for the touch icon by name even without a <link>: send
  // them to the configured favicon (else the logo, else the default icon).
  app.get(['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const site = await getPublicSiteSettings();
      res.set('Cache-Control', 'public, max-age=3600').redirect(302, safeIconRedirect(site.faviconUrl, site.logoUrl));
    } catch (err) {
      next(err);
    }
  });

  // WordPress addresses people and bookmarks still carry after a move: the sign-in
  // page (keeping a same-site `redirect_to` as Mayo's `next`) and the admin. A posted
  // WordPress sign-in form is dropped by the redirect, never read.
  app.all('/wp-login.php', (req: Request, res: Response) => {
    const target = typeof req.query.redirect_to === 'string' ? req.query.redirect_to : '';
    const next = /^\/(?!\/)[^\s\\]*$/.test(target) ? `/login?next=${encodeURIComponent(target)}` : '/login';
    res.set('Cache-Control', 'no-store').redirect(302, next);
  });
  app.all(/^\/wp-admin(?:\/.*)?$/, (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store').redirect(302, '/admin');
  });

  // Mayo has no XML-RPC endpoint: say so plainly instead of answering a themed 404
  // that WordPress clients and probes try to parse as XML.
  app.all('/xmlrpc.php', (req: Request, res: Response) => {
    res.set('Allow', 'OPTIONS').set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    res.status(405).type('text/plain').send('XML-RPC is not supported by this site. Use /wp-json/ or /api/v1/ instead.\n');
  });

  // The same sitemap addresses as plain text, one per line (/sitemap.txt, /sitemap-2.txt, …).
  app.get(['/sitemap.txt', '/sitemap-:page.txt'], async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = req.params.page === undefined ? undefined : Number(req.params.page);
      const text =
        page === undefined || (Number.isInteger(page) && page >= 1)
          ? await publicRouteCache.cachedText(`txt:sitemap:${page ?? ''}`, () => sitemapTxt(getEnvConfig().SITE_URL.replace(/\/+$/, ''), page))
          : null;
      if (text === null) {
        res.status(404).set('X-Robots-Tag', 'noindex, follow').type('text/plain').send('Not found');
        return;
      }
      res.type('text/plain').setHeader('X-Robots-Tag', 'noindex, follow').send(text);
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
      const match = await matchAndRecordRedirect(
        db,
        req.path,
        (err) => config.logger.warn({ err }, 'Failed to record redirect hit'),
        // The visitor's query rides along when the target has none of its own.
        req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : ''
      );
      if (match) {
        if (match.statusCode === 410) {
          // A removed page still helps the visitor onward: similar public pages and search.
          const suggestions = await notFoundSuggestions(req.path).catch(() => []);
          const links = suggestions
            .map((s) => `<li><a href="${escapeHtml(s.path)}">${escapeHtml(s.title)}</a></li>`)
            .join('');
          res
            .status(410)
            .set('X-Robots-Tag', 'noindex, follow')
            // Never cached: the owner may remove the rule, and then the page
            // (or its replacement) has to answer instead of a stored 410.
            .set('Cache-Control', 'no-store')
            .type('text/html')
            .send(
              '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>410 Gone</title></head><body>' +
                '<h1>410 Gone</h1><p>This page has been removed.</p>' +
                (links ? `<p>You may be looking for:</p><ul>${links}</ul>` : '') +
                '<p><a href="/">Home</a> · <a href="/search">Search</a></p></body></html>'
            );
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

  // One canonical address per public page: trailing/duplicate slashes, an
  // index.html tail and a first-page parameter are duplicate copies, so they
  // move permanently to the canonical form before anything renders or caches.
  // After the redirect manager, so an owner's redirect answers in one hop.
  // Reserved paths are exempt: hashed asset names (/_astro/...) are case-sensitive.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isReservedPath(req.path)) {
      next();
      return;
    }
    try {
      decodeURIComponent(req.path);
    } catch (err) {
      next(err); // a broken % code: 400, not a redirect to an address that is broken in another way
      return;
    }
    const search = req.originalUrl.includes('?') ? `?${req.originalUrl.split('?').slice(1).join('?')}` : '';
    const target = canonicalPathRedirect(req.path, search);
    if (target) {
      res.redirect(301, target);
      return;
    }
    next();
  });

  // WordPress-shaped addresses (`/?feed=rss2`, `/feed`, `/?s=<query>`) 301 to the canonical
  // feed/search address. After the redirect manager, so an owner's own redirect still wins.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    const target = feedAliasTarget(req.path, req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    if (target) {
      res.redirect(301, target);
      return;
    }
    next();
  });

  // WordPress plain-permalink aliases (/?cat=, /?tag=, /?author=, /?post_type=, /?name=,
  // /?pagename=) 301 to the canonical address, after the redirect manager so an owner's
  // redirect for the home page wins. Other query parameters (utm_*, …) ride along.
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path !== '/') {
      next();
      return;
    }
    const alias = wpAliasFromQuery(new URLSearchParams(req.url.split('?')[1] ?? ''));
    if (!alias) {
      next();
      return;
    }
    try {
      const target = await resolveWpAliasTarget(getDatabase().db, alias);
      if (!target) {
        next();
        return;
      }
      const keep = new URLSearchParams(req.url.split('?')[1] ?? '');
      for (const key of ['name', 'pagename', 'cat', 'tag', 'author', 'post_type']) keep.delete(key);
      const query = keep.toString();
      res.redirect(301, query ? `${target}?${query}` : target);
    } catch (err) {
      config.logger.error({ err, path: req.path }, 'WordPress alias lookup failed');
      next();
    }
  });

  // Pretty pagination (`/page/2`, `/category/news/page/3` — the WordPress shape old links and
  // imported menus carry) 301s to the one canonical list address (`/?page=2`). After the
  // redirect manager, so an owner's redirect for the pretty address wins. A published page
  // whose slug is the number (`/page/2` naming that page) and a type with no archive are
  // left alone: real content and plugin pages keep their addresses.
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isReservedPath(req.path)) {
      next();
      return;
    }
    const search = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    const target = pagedPathRedirect(req.path, search);
    if (!target) {
      next();
      return;
    }
    try {
      const segments = req.path.split('/').filter(Boolean);
      const head = segments.slice(0, -2);
      if (head.length === 0) {
        if (await getPublishedPostBySlug('page', segments[segments.length - 1]!)) {
          next();
          return;
        }
      } else if (head.length === 1 && !(await getArchivePostType(head[0]!))) {
        next();
        return;
      }
    } catch (err) {
      config.logger.error({ err, path: req.path }, 'Pretty pagination lookup failed');
      next();
      return;
    }
    res.redirect(301, target);
  });

  // Feed autodiscovery for readers and browsers, as an HTTP header beside the head links a
  // theme may or may not print. Public pages only; the archive's own feed leads on archives.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      !isReservedPath(req.path) &&
      !/^\/(?:login|register|account|search|__preview)(?:\/|$)/.test(req.path)
    ) {
      res.setHeader('Link', `${feedLinkHeader(req.path)}, ${publicDiscoveryLinkHeader()}`);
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
    if ((req.method !== 'GET' && req.method !== 'HEAD') || (isReservedPath(req.path) && req.path !== '/search')) { // the search page is the theme's
      next();
      return;
    }
    if (req.query.mayo_preview === undefined) {
      // A link or search form inside the preview: stay in the preview. Without the mark the browser refuses to frame the page.
      const from = req.get('referer');
      if (from && URL.canParse(from) && new URL(from).host === req.get('host') && new URL(from).searchParams.has('mayo_preview')) {
        const target = new URL(req.originalUrl.replace(/^[/\\]+/, '/'), 'http://localhost');
        target.searchParams.set('mayo_preview', '1');
        res.setHeader('Cache-Control', 'private, no-store');
        res.redirect(302, target.pathname + target.search);
        return;
      }
      next();
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    void (async () => {
      const token = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()];
      const session = token ? await resolveSession(getDatabase().db, token) : null;
      const canManage =
        session &&
        (session.user.roleId === 'super-admin' || session.user.permissions.includes('settings:manage')) &&
        !(await mustEnrolMfa(getDatabase().db, session.user));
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
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isReservedPath(req.path) || currentRoutedPage()) return next();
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
      app.use(async (req: Request, res: Response, next: NextFunction) => {
        const sessionCookie = (req.cookies as Record<string, string> | undefined)?.[getSessionCookieName()];
        // A visitor holding a post-unlock cookie may be shown a body nobody else may see: never read or store the cache for them.
        const hasPostUnlock = (req.headers.cookie ?? '').includes('mayo_pw_');
        if (req.method !== 'GET' || req.path.startsWith('/_astro') || Boolean(sessionCookie) || hasPostUnlock || currentRoutedPage()) {
          // Signed-in / post-unlock pages differ per visitor (task 121): say so
          // outright, or a shared cache may keep this copy by heuristic. A
          // downstream private/no-store header (preview, members) still wins.
          if ((req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/_astro') && (sessionCookie || hasPostUnlock)) {
            if (!res.getHeader('cache-control')) res.setHeader('Cache-Control', 'private, no-store');
          }
          next();
          return;
        }

        // Only cache URLs whose query uses known params; otherwise `/?x=1`, `/?x=2`, …
        // would each create an entry and evict real pages from the LRU.
        const baseKey = buildPublicCacheKey(req.path, req.query as Record<string, unknown>);
        // One copy per cookie choice: a consent banner shows only to visitors who have not chosen yet.
        const consent = currentConsent();
        const categories = currentConsentCategories();
        const cacheKey =
          baseKey !== null && consent ? `${baseKey}#consent=${consent}:${(categories ?? []).join(',')}` : baseKey;
        if (cacheKey === null) {
          next();
          return;
        }
        const sMaxAge = await publicCacheSMaxAge();
        const sendCached = (): boolean => {
          const cached = publicRouteCache.get(cacheKey);
          if (!cached) return false;
          const etag = etagOfHtml(cached.html);
          res.setHeader('ETag', etag);
          if (etagMatches(req.header('if-none-match'), etag)) {
            res.setHeader('X-Cache', 'HIT');
            res.setHeader('Cache-Control', `public, s-maxage=${sMaxAge}`);
            // A 304 refreshes the stored copy's headers (task 122), so it
            // carries the purge tags just like the 200 hit below.
            res.setHeader('Cache-Tag', cacheTagsForPath(req.path).join(','));
            res.status(304).end();
            return true;
          }
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('Cache-Control', `public, s-maxage=${sMaxAge}`);
          res.setHeader('Cache-Tag', cacheTagsForPath(req.path).join(','));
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
              !res.getHeader('set-cookie') &&
              chunks.length > 0
            ) {
              const html = Buffer.concat(chunks).toString('utf8');
              publicRouteCache.set(cacheKey, {
                html,
                statusCode: 200,
                contentType: 'text/html; charset=utf-8',
                tags: cacheTagsForPath(req.path),
              });
            }
            return (origEnd as (...a: unknown[]) => Response)(chunk, ...args);
          }) as typeof res.end;

          res.setHeader('X-Cache', 'MISS');
          // Public cache headers for the first render too (task 121); a downstream
          // private/no-store header still overwrites this. The ETag itself is only
          // known once rendered, so it is sent on cache hits (revalidation -> 304).
          // No stale-while-revalidate: browsers obey it too, and showed visitors the old
          // page (after a theme switch without its styles) for a minute after a change.
          const existingCc = String(res.getHeader('cache-control') ?? '');
          if (!existingCc) res.setHeader('Cache-Control', `public, s-maxage=${sMaxAge}`);
          // The first render is the copy a shared cache stores (task 122): it
          // needs the purge tags too, not only later hits. Never tag a copy
          // already marked private/no-store.
          if (!res.getHeader('cache-tag') && !existingCc.includes('private') && !existingCc.includes('no-store')) {
            res.setHeader('Cache-Tag', cacheTagsForPath(req.path).join(','));
          }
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
