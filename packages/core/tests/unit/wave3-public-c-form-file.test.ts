import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { createDatabase, schemaFor, type DatabaseConnection } from '../../src/server/db/client.js';
import { erasePersonalData, purgeOldFormSubmissions } from '../../src/server/services/privacy/personal-data.js';
import { resolvePluginFile } from '../../src/server/services/plugins/plugin-files.js';
import { createSavedView, listSavedViews } from '../../src/server/services/content/content-saved-views.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { formSubmissions } from '../../src/server/db/schema.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import {
  createForm,
  deleteForm,
  listFormSubmissions,
  resolveFormSubmissionFile,
  submitForm,
  FORM_FILE_MAX_BYTES,
  type FormFieldConfig,
} from '../../src/plugins/form-builder/form-service.js';

// Task 130 (server side): a form file field stores its upload privately —
// outside the public uploads folder, under a generated name — and only a
// forms manager can read it back through the service.

let conn: DatabaseConnection | undefined;
let siteDir: string | undefined;
afterEach(() => {
  conn?.close();
  conn = undefined;
  if (siteDir) rmSync(siteDir, { recursive: true, force: true });
  siteDir = undefined;
});

const FIELDS: FormFieldConfig[] = [
  { key: 'name', label: 'Name', type: 'text', required: true },
  { key: 'kind', label: 'Kind', type: 'radio', required: false, options: ['job', 'other'] },
  { key: 'resume', label: 'Resume', type: 'file', required: true },
  { key: 'extra', label: 'Extra file', type: 'file', required: true, showIf: { field: 'kind', equals: 'other' } },
];

const setup = async () => {
  siteDir = mkdtempSync(join(tmpdir(), 'mayo-form-file-'));
  conn = createDatabase(':memory:');
  runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
  const db = conn.db as never;
  const form = await createForm(db, { name: 'Apply', fields: FIELDS });
  return { db, form, siteDir };
};

const privateDir = (dir: string) => join(dir, 'data', 'private-files', 'form-builder');
const storedNames = (dir: string) => (existsSync(privateDir(dir)) ? readdirSync(privateDir(dir)) : []);
const pdf = (text = 'hello') => ({ originalName: 'My Resume (final).PDF', bytes: Buffer.from(`%PDF-${text}`) });

describe('private form file upload (task 130)', () => {
  it('stores the upload outside /uploads under a generated name and resolves it for managers only', async () => {
    const { db, form, siteDir: dir } = await setup();
    const res = await submitForm(db, {
      formIdOrSlug: form.id,
      payload: { name: 'Ada', kind: 'job' },
      files: { resume: pdf() },
      siteDir: dir,
    });
    expect(res.isSpam).toBe(false);
    // The stored value names the submission and field, never the visitor's path.
    expect(res.data.resume).toMatch(new RegExp(`^${res.submissionId}-resume-[A-Za-z0-9._-]+\\.pdf$`));
    expect(res.data.extra).toBe('');
    expect(storedNames(dir)).toEqual([res.data.resume]);
    expect(readFileSync(join(privateDir(dir), res.data.resume!), 'utf8')).toBe('%PDF-hello');
    expect(existsSync(join(dir, 'uploads'))).toBe(false);

    const resolved = await resolveFormSubmissionFile(db, form.id, res.submissionId, 'resume', dir);
    expect(resolved?.filename).toBe(res.data.resume);
    expect(resolved && readFileSync(resolved.path, 'utf8')).toBe('%PDF-hello');
    // Another form, another field, or a tampered stored value resolves to nothing.
    expect(await resolveFormSubmissionFile(db, 'no-such-form', res.submissionId, 'resume', dir)).toBeNull();
    expect(await resolveFormSubmissionFile(db, form.id, res.submissionId, 'extra', dir)).toBeNull();
    await execRun(
      (db as never as typeof conn.db)
        .update(formSubmissions)
        .set({ dataJson: JSON.stringify({ ...res.data, resume: '../../mayo.db' }) })
        .where(eq(formSubmissions.id, res.submissionId))
    );
    expect(await resolveFormSubmissionFile(db, form.id, res.submissionId, 'resume', dir)).toBeNull();
  });

  it('refuses dangerous, empty, oversized and misplaced files, storing nothing', async () => {
    const { db, form, siteDir: dir } = await setup();
    const base = { formIdOrSlug: form.id, payload: { name: 'Ada', kind: 'job' }, siteDir: dir };
    for (const name of ['x.html', 'x.svg', 'x.exe', 'x.php', 'x.pdf.exe', 'noext', '.pdf', 'x.pdf ']) {
      await expect(
        submitForm(db, { ...base, files: { resume: { originalName: name, bytes: Buffer.from('x') } } }),
        name
      ).rejects.toThrow(/Resume/);
    }
    // Content must match the claimed type: a program renamed to .pdf is refused.
    await expect(
      submitForm(db, { ...base, files: { resume: { originalName: 'x.pdf', bytes: Buffer.from('MZ\x90\x00program-bytes-here') } } })
    ).rejects.toThrow(/Resume/);
    await expect(submitForm(db, { ...base, files: { resume: { originalName: 'x.pdf', bytes: Buffer.alloc(0) } } })).rejects.toThrow(/empty/);
    await expect(
      submitForm(db, { ...base, files: { resume: { originalName: 'x.pdf', bytes: Buffer.alloc(FORM_FILE_MAX_BYTES + 1) } } })
    ).rejects.toThrow(/too large|at most/);
    // A text value is not an upload, and a file for a text/unknown field is refused.
    await expect(submitForm(db, { ...base, payload: { name: 'Ada', resume: 'see attached' } })).rejects.toThrow(/Resume/);
    await expect(submitForm(db, { ...base, files: { resume: pdf(), name: pdf() } })).rejects.toThrow(/Name|not a file/);
    await expect(submitForm(db, { ...base, files: { resume: pdf(), nope: pdf() } })).rejects.toThrow(/nope|not a file/);
    // A required visible file field with no file is required, like any field.
    await expect(submitForm(db, { ...base })).rejects.toThrow(/Resume.*required/);
    expect(storedNames(dir)).toEqual([]);
    expect(await listFormSubmissions(db, form.id)).toEqual([]);
  });

  it('a hidden file field and a honeypot submission store no file', async () => {
    const { db, form, siteDir: dir } = await setup();
    const res = await submitForm(db, {
      formIdOrSlug: form.id,
      payload: { name: 'Ada', kind: 'job' },
      files: { resume: pdf(), extra: { originalName: 'extra.txt', bytes: Buffer.from('secret') } },
      siteDir: dir,
    });
    expect(res.data.extra).toBe('');
    expect(storedNames(dir)).toEqual([res.data.resume]);

    const spam = await submitForm(db, {
      formIdOrSlug: form.id,
      payload: { name: 'Bot', _hp: 'x' },
      files: { resume: pdf('spam') },
      siteDir: dir,
    });
    expect(spam.isSpam).toBe(true);
    expect(storedNames(dir)).toEqual([res.data.resume]);
    expect(await listFormSubmissions(db, form.id)).toHaveLength(1);
  });

  it('the no-JavaScript form renders a file input and posts as multipart', async () => {
    const { form } = await setup();
    const { formHtml } = await import('../../src/server/services/content/design-layout.js');
    const html = formHtml(form);
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('type="file" name="resume"');
    expect(html).toContain('accept=".pdf,');
    expect(html).not.toContain('.svg');
  });

  it('deleting the form deletes its stored files', async () => {
    const { db, form, siteDir: dir } = await setup();
    await submitForm(db, {
      formIdOrSlug: form.id,
      payload: { name: 'Ada', kind: 'other' },
      files: { resume: pdf(), extra: { originalName: 'extra.txt', bytes: Buffer.from('more') } },
      siteDir: dir,
    });
    expect(storedNames(dir)).toHaveLength(2);
    await deleteForm(db, form.id, dir);
    expect(storedNames(dir)).toEqual([]);
  });

  it('privacy erasure and the retention purge delete the stored files too', async () => {
    const { db, siteDir: dir } = await setup();
    const contact = await createForm(db, {
      name: 'Contact',
      fields: [
        { key: 'email', label: 'Email', type: 'email', required: true },
        { key: 'note', label: 'Note', type: 'text', required: false },
        { key: 'resume', label: 'Resume', type: 'file', required: true },
      ],
    });
    const other = await submitForm(db, {
      formIdOrSlug: contact.id,
      payload: { email: 'other@example.com' },
      files: { resume: pdf('other') },
      siteDir: dir,
    });
    // The note names the other submission's file: erasing this person must
    // never delete a file that is not their own submission's upload.
    const mine = await submitForm(db, {
      formIdOrSlug: contact.id,
      payload: { email: 'ada@example.com', note: other.data.resume },
      files: { resume: pdf('mine') },
      siteDir: dir,
    });
    expect(resolvePluginFile('form-builder', mine.data.resume, dir)).not.toBeNull();
    expect(resolvePluginFile('form-builder', other.data.resume, dir)).not.toBeNull();

    const erased = await erasePersonalData(db, 'ada@example.com', { siteDir: dir });
    expect(erased.formSubmissionsDeleted).toBe(1);
    expect(resolvePluginFile('form-builder', mine.data.resume, dir)).toBeNull();
    expect(resolvePluginFile('form-builder', other.data.resume, dir)).not.toBeNull();

    const purged = await purgeOldFormSubmissions(db, 1, new Date(Date.now() + 2 * 86_400_000), dir);
    expect(purged).toBe(1);
    expect(resolvePluginFile('form-builder', other.data.resume, dir)).toBeNull();
    expect(storedNames(dir)).toEqual([]);
  });

  it('privacy erasure deletes the person\'s saved content views', async () => {
    const { db } = await setup();
    const { roles, users } = schemaFor(db);
    const now = new Date().toISOString();
    await execRun(db.insert(roles).values({ id: 'author', name: 'Author', description: '', isSystem: true, createdAt: now }));
    await execRun(db.insert(users).values({
      id: 'view-owner', username: 'view-owner', email: 'owner@example.com',
      passwordHash: 'x', displayName: 'Owner', roleId: 'author', createdAt: now, updatedAt: now,
    }));
    await createSavedView(db, 'view-owner', { name: 'My drafts', postType: 'post', query: { status: 'draft' } });
    expect(await listSavedViews(db, 'view-owner')).toHaveLength(1);
    await erasePersonalData(db, 'owner@example.com');
    expect(await listSavedViews(db, 'view-owner')).toEqual([]);
  });
});
