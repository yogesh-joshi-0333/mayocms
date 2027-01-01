/**
 * @module admin/upload-queue.ts
 * @description Per-file state for the media upload queue (task 64): files
 * upload one at a time with progress, one failure never stops the rest,
 * and a failed or cancelled file can be retried on its own.
 */

export type UploadStatus = 'queued' | 'uploading' | 'done' | 'failed' | 'cancelled';

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  status: UploadStatus;
  /** 0 to 100. */
  progress: number;
  error?: string;
}

export function createUploadItem(id: string, name: string, size: number): UploadItem {
  return { id, name, size, status: 'queued', progress: 0 };
}

/** Returns a new list with one item updated; progress is clamped to 0-100. */
export function markUpload(items: UploadItem[], id: string, patch: Partial<UploadItem>): UploadItem[] {
  return items.map((item) => (item.id === id
    ? { ...item, ...patch, progress: Math.max(0, Math.min(100, patch.progress ?? item.progress)) }
    : item));
}

/**
 * Adding more files: finished uploads leave the list, but failed and
 * cancelled ones stay so they can still be retried (task 64).
 */
export function mergeUploadQueue(existing: UploadItem[], added: UploadItem[]): UploadItem[] {
  return [...existing.filter((item) => item.status !== 'done'), ...added];
}

/** The next file to upload, or null when the queue is drained. */
export function nextQueued(items: UploadItem[]): UploadItem | null {
  return items.find((item) => item.status === 'queued') ?? null;
}

/** Plain-words queue line for the library screen. */
export function uploadSummary(items: UploadItem[]): string {
  const done = items.filter((i) => i.status === 'done').length;
  const failed = items.filter((i) => i.status === 'failed' || i.status === 'cancelled').length;
  const waiting = items.filter((i) => i.status === 'queued' || i.status === 'uploading').length;
  return `${done} uploaded, ${failed} failed, ${waiting} waiting or uploading.`;
}
