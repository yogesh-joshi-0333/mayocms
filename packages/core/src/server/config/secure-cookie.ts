import type { Request } from 'express';
import { getEnvConfig } from './env.js';

/**
 * Whether a cookie must carry the Secure flag: in production, whenever the request came over HTTPS
 * (req.secure honours TRUST_PROXY), and whenever the site's public URL is https. Then the session
 * cookie is never sent over plain HTTP, even on a site that forgot NODE_ENV=production.
 */
export function secureCookie(req: Request): boolean {
  return process.env.NODE_ENV === 'production' || req.secure || /^https:\/\//i.test(getEnvConfig().SITE_URL);
}
