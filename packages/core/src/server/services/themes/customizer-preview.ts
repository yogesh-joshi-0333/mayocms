/**
 * @module services/themes/customizer-preview.ts
 * @description Live theme customiser (Admin → Customise). Unsaved values ("draft") are held in
 * memory per admin session. The public renderer applies a draft only inside a request that
 * carries `?mayo_preview=1` AND the session that owns the draft (see app.ts); those responses are
 * `private, no-store` and skip the page cache, so a draft never reaches other visitors.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { FontFamilyKey } from '../../../shared/fonts.js';
import type { UiButtons, UiCorners, UiSpacing } from '../../../shared/ui-tokens.js';

export interface CustomizerDraft {
  siteTitle?: string;
  siteTagline?: string;
  primaryColor?: string;
  logoUrl?: string;
  /** Menu shown in the header location; null shows the default navigation. */
  headerMenuId?: string | null;
  /** Look choices (shared/ui-tokens.ts). */
  uiCorners?: UiCorners;
  uiButtons?: UiButtons;
  uiSpacing?: UiSpacing;
  fontFamily?: FontFamilyKey;
}

// On globalThis because the Astro SSR bundles carry their own copy of this module.
const g = globalThis as unknown as { __mayo_customizer_preview__?: AsyncLocalStorage<CustomizerDraft> };
const previewStore = (g.__mayo_customizer_preview__ ??= new AsyncLocalStorage<CustomizerDraft>());

/** Draft applied to the current request, or null (every normal request). */
export function getActivePreviewDraft(): CustomizerDraft | null {
  return previewStore.getStore() ?? null;
}

export function runWithPreviewDraft<T>(draft: CustomizerDraft, fn: () => T): T {
  return previewStore.run(draft, fn);
}

const DRAFT_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_DRAFTS = 500;
const drafts = new Map<string, { draft: CustomizerDraft; expiresAt: number }>();

/** One draft per user session (app-password calls get their own key and never match a cookie). */
export function draftKeyFor(session: { sessionId: string; user: { id: string } }): string {
  return `${session.user.id}:${session.sessionId}`;
}

export function saveDraft(key: string, draft: CustomizerDraft): void {
  drafts.delete(key);
  if (drafts.size >= MAX_DRAFTS) {
    const oldest = drafts.keys().next().value;
    if (oldest !== undefined) drafts.delete(oldest);
  }
  drafts.set(key, { draft, expiresAt: Date.now() + DRAFT_TTL_MS });
}

export function readDraft(key: string): CustomizerDraft | null {
  const entry = drafts.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    drafts.delete(key);
    return null;
  }
  return entry.draft;
}

export function clearDraft(key: string): void {
  drafts.delete(key);
}
