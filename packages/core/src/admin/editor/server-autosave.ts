/**
 * @module admin/editor/server-autosave.ts
 * @description The per-user server autosave (task 57): a recovery copy of
 * what is in the editor, kept on the server for every status, offered back
 * when the post is reopened. It never changes the post itself — no slug
 * change, no revision, no publish — until the author presses Save.
 */
import { adminDateTime } from '../admin-dates';

export interface AutosaveFields {
  title: string;
  excerpt: string;
  seoTitle: string;
  seoDescription: string;
  contentBlocks: Array<Record<string, unknown>>;
  customFields: Record<string, unknown>;
  termIds: string[];
}

export interface ServerAutosave extends Partial<AutosaveFields> {
  savedAt: string;
  /** True when the post was saved by someone after this autosave was written. */
  stale?: boolean;
}

const norm = (v: string | null | undefined) => (v ?? '').trim();

/** True when the autosave holds different text than the post as loaded. */
export function autosaveDiffers(autosave: ServerAutosave | null, current: AutosaveFields): boolean {
  if (!autosave) return false;
  return JSON.stringify([
    norm(autosave.title), norm(autosave.excerpt), norm(autosave.seoTitle), norm(autosave.seoDescription),
    autosave.contentBlocks ?? [], autosave.customFields ?? {}, [...(autosave.termIds ?? [])].sort(),
  ]) !== JSON.stringify([
    norm(current.title), norm(current.excerpt), norm(current.seoTitle), norm(current.seoDescription),
    current.contentBlocks, current.customFields, [...current.termIds].sort(),
  ]);
}

/** What PUT /autosave sends. Status and slug are deliberately absent. */
export function autosavePayload(current: AutosaveFields, baseUpdatedAt?: string) {
  return {
    title: norm(current.title) || undefined,
    excerpt: norm(current.excerpt) || null,
    seoTitle: norm(current.seoTitle) || null,
    seoDescription: norm(current.seoDescription) || null,
    contentBlocks: current.contentBlocks,
    customFields: current.customFields,
    termIds: current.termIds,
    ...(baseUpdatedAt ? { baseUpdatedAt } : {}),
  };
}

/** Plain-words banner for the recovery offer. */
export function autosaveBanner(autosave: ServerAutosave): string {
  const when = adminDateTime(autosave.savedAt);
  return autosave.stale
    ? `You have autosaved text from ${when} that was not saved, but this post has changed since then. Getting it back replaces what is in the editor now (nothing is saved until you press Save).`
    : `You have autosaved text from ${when} that was not saved. Do you want it back in the editor?`;
}
