import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { autosaveBanner, autosaveDiffers, autosavePayload } from '../../src/admin/editor/server-autosave.js';
import { expirySummary, reviewSummary } from '../../src/admin/editor/EditorialPanel.js';
import { createUploadItem, markUpload, nextQueued, uploadSummary } from '../../src/admin/upload-queue.js';
import { parseSetupDraft, serializeSetupDraft } from '../../src/admin/setup/setup-draft.js';
import { UpdateSettingsSchema } from '../../src/server/services/system/site-settings-schema.js';
import { SITE_SETTING_ENTRIES } from '../../src/server/services/system/settings-registry.js';

const read = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');

describe('server autosave offer (task 57)', () => {
  const current = {
    title: 'Saved title', excerpt: '', seoTitle: '', seoDescription: '',
    contentBlocks: [{ type: 'paragraph', attrs: { text: 'saved' } }],
    customFields: {}, termIds: ['t1'],
  };
  const saved = { ...current, savedAt: '2026-12-31T00:00:00.000Z', stale: false };

  it('offers only when the autosave text differs from the loaded post', () => {
    expect(autosaveDiffers(saved, current)).toBe(false);
    expect(autosaveDiffers({ ...saved, title: 'Newer title' }, current)).toBe(true);
    expect(autosaveDiffers({ ...saved, contentBlocks: [] }, current)).toBe(true);
    expect(autosaveDiffers(null, current)).toBe(false);
  });

  it('builds a payload that never carries status or slug', () => {
    const payload = autosavePayload({ ...current, title: '  Draft  ' }, '2026-12-31T00:00:00.000Z');
    expect(payload).toMatchObject({ title: 'Draft', baseUpdatedAt: '2026-12-31T00:00:00.000Z', termIds: ['t1'] });
    expect(payload).not.toHaveProperty('status');
    expect(payload).not.toHaveProperty('slug');
  });

  it('warns plainly when the post changed after the autosave', () => {
    expect(autosaveBanner(saved)).toContain('not saved');
    expect(autosaveBanner({ ...saved, stale: true })).toContain('changed since');
  });

  it('editor wires GET offer, PUT autosave for every status, and DELETE on discard', () => {
    const editor = read('src/admin/views/PostEditorView.tsx');
    expect(editor).toContain('/autosave');
    expect(editor).toContain('Get my autosaved text back');
    expect(editor).not.toContain("status === 'draft' && Boolean(title.trim())");
  });
});

describe('review comments and expiry UI helpers (task 70)', () => {
  it('counts open review comments', () => {
    expect(reviewSummary([])).toBe('No review comments yet.');
    expect(reviewSummary([
      { id: '1', body: 'a', authorName: 'A', createdAt: '2026-12-31T00:00:00.000Z', resolved: false },
      { id: '2', body: 'b', authorName: 'B', createdAt: '2026-12-31T00:00:00.000Z', resolved: true },
    ])).toBe('1 open review comment.');
  });

  it('describes the end date in plain words', () => {
    expect(expirySummary(null)).toContain('No end date');
    expect(expirySummary({ at: '2027-01-05T04:30:00.000Z', action: 'archived' })).toContain('archived');
  });

  it('panel loads and writes review comments and expiry', () => {
    const panel = read('src/admin/editor/EditorialPanel.tsx');
    expect(panel).toContain('/review-comments');
    expect(panel).toContain('/expiry');
    expect(panel).toContain('Review comments');
    expect(panel).toContain('End date');
  });
});

describe('media upload queue (task 64)', () => {
  it('tracks per-file progress, failure, cancel and retry without losing the rest', () => {
    let items = [createUploadItem('a', 'a.jpg', 100), createUploadItem('b', 'b.jpg', 200), createUploadItem('c', 'c.jpg', 300)];
    expect(nextQueued(items)?.id).toBe('a');
    items = markUpload(items, 'a', { status: 'uploading', progress: 40 });
    items = markUpload(items, 'a', { status: 'done', progress: 100 });
    items = markUpload(items, 'b', { status: 'failed', error: 'Too large' });
    expect(nextQueued(items)?.id).toBe('c');
    items = markUpload(items, 'b', { status: 'queued', progress: 0, error: undefined });
    expect(uploadSummary(items)).toBe('1 uploaded, 0 failed, 2 waiting or uploading.');
    items = markUpload(items, 'c', { status: 'cancelled' });
    expect(nextQueued(items)?.id).toBe('b');
  });

  it('media library uploads through the queue with progress and cancel', () => {
    const modal = read('src/admin/components/MediaLibraryModal.tsx');
    expect(modal).toContain('upload-queue');
    expect(modal).toContain('XMLHttpRequest');
    expect(modal).toContain('Cancel upload');
    expect(modal).toContain('Retry');
  });

  it('quota is a real setting: schema, registry and Settings field agree', () => {
    const parsed = UpdateSettingsSchema.partial().parse({ mediaQuotaMb: 512 });
    expect(parsed.mediaQuotaMb).toBe(512);
    expect(() => UpdateSettingsSchema.partial().parse({ mediaQuotaMb: -1 })).toThrow();
    expect(SITE_SETTING_ENTRIES.some((e) => e.key === 'media_quota_mb')).toBe(true);
    expect(read('src/admin/views/SettingsView.tsx')).toContain('mediaQuotaMb');
    expect(read('src/server/routes/settings.ts')).toContain('media_quota_mb');
  });
});

describe('setup draft survives a reload, secrets never stored (U25)', () => {
  const form = {
    databaseType: 'postgres' as const, databaseUrl: 'postgres://u:secret@host/db',
    siteTitle: 'Bakery', tagline: 'Fresh', timezone: 'Asia/Kolkata',
    adminUsername: 'owner', adminEmail: 'a@example.com',
    adminPassword: 'Secret123', confirmPassword: 'Secret123',
    brandName: 'Bakery', primaryColor: '#2563eb', logoUrl: '',
    telemetry: false, siteKind: '', setupCode: '123456',
  };

  it('serializes step and safe fields only', () => {
    const raw = serializeSetupDraft(3, form);
    expect(raw).not.toContain('Secret123');
    expect(raw).not.toContain('123456');
    expect(raw).not.toContain('secret@host');
    const restored = parseSetupDraft(raw, form);
    expect(restored?.step).toBe(3);
    expect(restored?.form.siteTitle).toBe('Bakery');
    expect(restored?.form.adminPassword).toBe('');
    expect(restored?.form.setupCode).toBe('');
    expect(restored?.form.databaseUrl).toBe('');
  });

  it('refuses damaged or out-of-range drafts', () => {
    expect(parseSetupDraft('not json', form)).toBeNull();
    expect(parseSetupDraft(JSON.stringify({ step: 99, form: {} }), form)).toBeNull();
    expect(parseSetupDraft(null, form)).toBeNull();
  });

  it('wizard restores and clears the draft', () => {
    const wizard = read('src/admin/setup/SetupWizard.tsx');
    expect(wizard).toContain('setup-draft');
    expect(wizard).toContain('sessionStorage');
  });
});
