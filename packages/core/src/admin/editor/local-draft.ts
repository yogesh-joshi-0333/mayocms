/**
 * @module admin/editor/local-draft.ts
 * @description Keeps what an author is typing in this browser until it is saved, so an expired sign-in, a lost
 * connection or a reload does not lose it. Also turns raw network/auth errors into plain words.
 */

/** The fields worth keeping. Everything else is reloaded from the server. */
export interface LocalDraft {
  title: string;
  slug: string;
  excerpt: string;
  seoTitle: string;
  seoDescription: string;
  contentBlocks: Array<Record<string, unknown>>;
  customFields: Record<string, unknown>;
  /** Optional so a copy kept by an older build still reads; absent means "not kept then", not "cleared". */
  ogImage?: string;
  featuredImage?: { id: string; url: string } | null;
  termIds?: string[];
  parentId?: string;
  /** Milliseconds since 1970 when this copy was kept. */
  savedAt: number;
}

const PREFIX = 'mayo:draft:';
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** One key per post type and post (or "new" for a post that has no id yet). */
export function draftKey(postType: string, postId?: string | null): string {
  return `${PREFIX}${postType}:${postId || 'new'}`;
}

/** Keep a copy. Returns false when the browser refuses (storage full or blocked); that is not an error for the user. */
export function keepDraft(key: string, draft: LocalDraft, storage: Pick<Storage, 'setItem'> = localStorage): boolean {
  try {
    storage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

/** The kept copy, or null when there is none, it is older than 14 days, or it is damaged. */
export function readDraft(key: string, now = Date.now(), storage: Pick<Storage, 'getItem' | 'removeItem'> = localStorage): LocalDraft | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<LocalDraft> | null;
    if (
      !value ||
      typeof value.title !== 'string' ||
      typeof value.savedAt !== 'number' ||
      !Array.isArray(value.contentBlocks) ||
      now - value.savedAt > MAX_AGE_MS
    ) {
      storage.removeItem(key);
      return null;
    }
    return {
      title: value.title,
      slug: typeof value.slug === 'string' ? value.slug : '',
      excerpt: typeof value.excerpt === 'string' ? value.excerpt : '',
      seoTitle: typeof value.seoTitle === 'string' ? value.seoTitle : '',
      seoDescription: typeof value.seoDescription === 'string' ? value.seoDescription : '',
      contentBlocks: value.contentBlocks,
      customFields: value.customFields && typeof value.customFields === 'object' ? value.customFields : {},
      ...(typeof value.ogImage === 'string' ? { ogImage: value.ogImage } : {}),
      ...(value.featuredImage === null ||
      (value.featuredImage && typeof value.featuredImage.id === 'string' && typeof value.featuredImage.url === 'string')
        ? { featuredImage: value.featuredImage }
        : {}),
      ...(Array.isArray(value.termIds) && value.termIds.every((t) => typeof t === 'string') ? { termIds: value.termIds } : {}),
      ...(typeof value.parentId === 'string' ? { parentId: value.parentId } : {}),
      savedAt: value.savedAt,
    };
  } catch {
    return null;
  }
}

/** Forget the kept copy (after a save, or when the author chooses to throw it away). */
export function dropDraft(key: string, storage: Pick<Storage, 'removeItem'> = localStorage): void {
  try {
    storage.removeItem(key);
  } catch {
    /* storage may be blocked */
  }
}

/** Forget every kept copy in this browser (when someone signs out, so the next person on a shared computer sees none). */
export function dropAllDrafts(storage: Pick<Storage, 'length' | 'key' | 'removeItem'> = localStorage): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {
    /* storage may be blocked */
  }
}

/** True when the kept copy has different text than the post as it is now. A field the copy never kept cannot differ. */
export function draftDiffers(draft: LocalDraft, current: Omit<LocalDraft, 'savedAt'>): boolean {
  const kept = (v: unknown, now: unknown) => (v === undefined ? now : v);
  return JSON.stringify([
    draft.title, draft.slug, draft.excerpt, draft.seoTitle, draft.seoDescription, draft.contentBlocks, draft.customFields,
    kept(draft.ogImage, current.ogImage ?? ''), kept(draft.featuredImage, current.featuredImage ?? null),
    kept(draft.termIds, current.termIds ?? []), kept(draft.parentId, current.parentId ?? ''),
  ]) !== JSON.stringify([
    current.title, current.slug, current.excerpt, current.seoTitle, current.seoDescription, current.contentBlocks, current.customFields,
    current.ogImage ?? '', current.featuredImage ?? null, current.termIds ?? [], current.parentId ?? '',
  ]);
}

export type SaveProblem = 'signed-out' | 'offline' | 'other';

/** Sorts a failed save into what the author can do about it. */
export function classifySaveProblem(err: unknown, code?: string, status?: number): SaveProblem {
  if (code === 'AUTH_UNAUTHORIZED' || status === 401) return 'signed-out';
  if (err instanceof TypeError || (err instanceof Error && /failed to fetch|networkerror|load failed/i.test(err.message))) return 'offline';
  return 'other';
}

/** Plain-words message for a failed save. */
export function saveProblemMessage(problem: SaveProblem, fallback: string): string {
  if (problem === 'signed-out') return 'You have been signed out. Your text is kept in this browser. Sign in again (it opens in a new tab), then come back here and press Save.';
  if (problem === 'offline') return 'Could not reach the site. Check your internet connection and try again. Your text is kept in this browser.';
  return fallback;
}
