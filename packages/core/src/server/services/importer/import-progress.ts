/**
 * @module services/importer/import-progress.ts
 * @description Durable progress for the WordPress/Mayo import (task 76/77): the running
 * import's done/total, its report or error, kept in one private settings row so the status
 * survives a restart and any copy of Mayo can answer it — not only the process importing.
 * A run that has said nothing for a long while is reported `interrupted`: the owner can
 * run the same file again instead of being told forever that an import is running.
 */

import { eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import type { ImportReport } from './wxr-importer.js';

export const IMPORT_PROGRESS_KEY = 'import_progress';
/** A running import silent for longer than this is treated as interrupted (server stopped). */
export const IMPORT_STALE_MS = 15 * 60 * 1000;

export interface ImportProgress {
  running: boolean;
  done: number;
  total: number;
  format?: 'wxr' | 'json';
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string;
  report?: ImportReport;
  error?: string;
  /** True when a run was left marked running but has been silent past IMPORT_STALE_MS. */
  interrupted?: boolean;
}

export function isImportProgressStale(state: ImportProgress, now: Date = new Date()): boolean {
  if (!state.running) return false;
  const updated = state.updatedAt ? Date.parse(state.updatedAt) : NaN;
  return !Number.isFinite(updated) || now.getTime() - updated > IMPORT_STALE_MS;
}

async function write(db: MayoDB, state: ImportProgress): Promise<ImportProgress> {
  const { siteSettings } = schemaFor(db);
  const value = JSON.stringify(state);
  const updatedAt = state.updatedAt ?? new Date().toISOString();
  await execRun(
    db
      .insert(siteSettings)
      .values({ key: IMPORT_PROGRESS_KEY, value, isPublic: false, updatedAt })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt } })
  );
  return state;
}

/** The stored progress, with `interrupted` set on a long-silent run; null when never imported. */
export async function readImportProgress(db: MayoDB, now: Date = new Date()): Promise<ImportProgress | null> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(
    db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, IMPORT_PROGRESS_KEY))
  );
  if (!row) return null;
  try {
    const state = JSON.parse(row.value) as ImportProgress;
    if (typeof state.done !== 'number' || typeof state.total !== 'number') return null;
    return isImportProgressStale(state, now) ? { ...state, interrupted: true } : state;
  } catch {
    return null;
  }
}

export async function beginImportProgress(db: MayoDB, format: 'wxr' | 'json', now: Date = new Date()): Promise<ImportProgress> {
  const at = now.toISOString();
  return write(db, { running: true, done: 0, total: 0, format, startedAt: at, updatedAt: at });
}

/** Records done/total, keeping the run's start and format. No-op without a running import. */
export async function updateImportProgress(db: MayoDB, done: number, total: number, now: Date = new Date()): Promise<void> {
  const current = await readImportProgress(db, now);
  if (!current?.running) return;
  await write(db, { ...current, interrupted: undefined, done, total, updatedAt: now.toISOString() });
}

export async function finishImportProgress(db: MayoDB, report: ImportReport, now: Date = new Date()): Promise<ImportProgress> {
  const current = await readImportProgress(db, now);
  const at = now.toISOString();
  return write(db, {
    running: false,
    done: current?.done ?? 0,
    total: current?.total ?? 0,
    format: current?.format,
    startedAt: current?.startedAt,
    updatedAt: at,
    finishedAt: at,
    report,
  });
}

export async function failImportProgress(db: MayoDB, error: string, now: Date = new Date()): Promise<ImportProgress> {
  const current = await readImportProgress(db, now);
  const at = now.toISOString();
  return write(db, {
    running: false,
    done: current?.done ?? 0,
    total: current?.total ?? 0,
    format: current?.format,
    startedAt: current?.startedAt,
    updatedAt: at,
    finishedAt: at,
    error,
  });
}
