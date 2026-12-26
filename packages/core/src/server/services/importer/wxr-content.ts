/**
 * @module services/importer/wxr-content.ts
 * @description What an imported WordPress text still needs after parsing: galleries, links to the old
 * site, pictures copied to this site, and a list of shortcodes nobody here understands.
 */
import { basename } from 'node:path/posix';
import type { MayoDB } from '../../db/client.js';
import { getEnvConfig } from '../../config/env.js';
import { getUploadsDir } from '../../config/paths.js';
import { processAndStoreMedia } from '../media/media-service.js';
import { pinnedRequest, resolvePublicAddress } from '../plugins/plugin-http.js';
import type { TipTapNode } from './gutenberg-parser.js';

export interface WpAttachment {
  id: string;
  url: string;
  alt: string;
  parent: string;
}

const host = (h: string) => h.toLowerCase().replace(/^www\./, '');
const parseUrl = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};
const cleanPath = (p: string) => p.replace(/\/+$/, '') || '/';

/** Turns `[gallery ids="1,2"]` (alone in a paragraph) into a gallery block and counts other shortcodes. */
export function convertShortcodes(nodes: TipTapNode[], postWpId: string, attachments: Map<string, WpAttachment>, left: Record<string, number>): TipTapNode[] {
  return nodes.map((node) => {
    const text = node.type === 'paragraph' && node.content?.length === 1 ? node.content[0]!.text?.trim() ?? '' : '';
    const m = /^\[([a-z][\w-]*)(\s[^\]]*)?\]/i.exec(text);
    if (!m) return node;
    if (m[1]!.toLowerCase() === 'gallery' && m[0].length === text.length) {
      const ids = /\bids=["'“”]?([\d,\s]+)/i.exec(m[2] ?? '')?.[1]?.split(',').map((id) => id.trim());
      const found = ids ? ids.flatMap((id) => attachments.get(id) ?? []) : [...attachments.values()].filter((a) => a.parent === postWpId);
      const images = found.filter((a) => !/\.(pdf|mp3|m4a|mp4|zip|docx?)$/i.test(a.url)).map((a) => ({ url: a.url, alt: a.alt }));
      if (images.length > 0) return { type: 'gallery', attrs: { images } };
    }
    left[m[1]!] = (left[m[1]!] ?? 0) + 1;
    return node;
  });
}

/** Calls `image` for every picture address and `link` for every link, and stores what they return. */
export async function rewriteAddresses(
  nodes: TipTapNode[],
  image: (src: string) => Promise<string>,
  link: (href: string) => Promise<string>
): Promise<void> {
  for (const node of nodes) {
    if (node.type === 'image' && typeof node.attrs?.src === 'string') node.attrs.src = await image(node.attrs.src);
    if (node.type === 'gallery') for (const img of node.attrs!.images as Array<{ url: string }>) img.url = await image(img.url);
    for (const mark of node.marks ?? []) {
      if (mark.type === 'link' && typeof mark.attrs?.href === 'string') mark.attrs = { ...mark.attrs, href: await link(mark.attrs.href) };
    }
    if (node.content) await rewriteAddresses(node.content, image, link);
  }
}

/** Answers where a link to the old site goes now; null when the link is not one, or its page did not come along. */
export function oldSiteLinks(siteUrls: string[], byPath: Map<string, string>, byId: Map<string, string>) {
  const hosts = new Set(siteUrls.flatMap((u) => parseUrl(u)?.hostname ?? []).map(host));
  const isOld = (href: string): URL | null => {
    const url = /^https?:/i.test(href) ? parseUrl(href) : null;
    return url && hosts.has(host(url.hostname)) ? url : null;
  };
  const target = (url: URL): string | null => {
    const id = url.searchParams.get('p') ?? url.searchParams.get('page_id');
    const path = cleanPath(url.pathname);
    const to = id ? byId.get(id) : byPath.get(path) ?? (path === '/' && !url.search ? '/' : /^\/(category|tag)\/[^/]+$/.test(path) ? path : null);
    return to ? to + url.hash : null;
  };
  return { isOld, target };
}

/** Reads one picture from the old site. Public addresses only, on every redirect too. */
export async function fetchPicture(address: string): Promise<Buffer> {
  let url = new URL(address);
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not a web address');
    const res = await pinnedRequest(url, await resolvePublicAddress(url.hostname), {
      timeoutMs: 10_000,
      maxBytes: getEnvConfig().MAX_UPLOAD_SIZE_MB * 1024 * 1024,
    });
    const location = res.headers.location;
    if (res.status >= 300 && res.status < 400 && typeof location === 'string') {
      url = new URL(location, url);
      continue;
    }
    if (res.status !== 200) throw new Error(`the old site answered ${res.status}`);
    return res.raw;
  }
  throw new Error('too many redirects');
}

const GIVE_UP_AFTER = 5;

/** Copies pictures into the media library, each address once. A picture that fails keeps its old address. */
export class PictureCopier {
  readonly failed: Array<{ url: string; error: string }> = [];
  copied = 0;
  private readonly done = new Map<string, Promise<{ id: string; url: string } | null>>();
  private inARow = 0;

  constructor(
    private readonly db: MayoDB,
    private readonly userId: string,
    private readonly alts: Map<string, string>,
    private readonly fetcher: (url: string) => Promise<Buffer> = fetchPicture
  ) {}

  copy(url: string): Promise<{ id: string; url: string } | null> {
    const known = this.done.get(url);
    if (known) return known;
    const job = this.run(url);
    this.done.set(url, job);
    return job;
  }

  private async run(url: string): Promise<{ id: string; url: string } | null> {
    try {
      // The old site is gone or refuses us: do not wait for every remaining picture.
      if (this.inARow >= GIVE_UP_AFTER) throw new Error('not tried, the old site did not answer');
      const buffer = await this.fetcher(url).catch((err: unknown) => {
        this.inARow += 1;
        throw err;
      });
      this.inARow = 0;
      const name = basename(new URL(url).pathname) || 'picture';
      const asset = await processAndStoreMedia(this.db, {
        buffer,
        originalName: decodeURIComponent(name),
        altText: this.alts.get(url),
        uploadedBy: this.userId,
        uploadsDir: getUploadsDir(),
      });
      this.copied += 1;
      return { id: asset.id, url: asset.url };
    } catch (err) {
      this.failed.push({ url, error: err instanceof Error ? err.message : 'could not be copied' });
      return null;
    }
  }
}
