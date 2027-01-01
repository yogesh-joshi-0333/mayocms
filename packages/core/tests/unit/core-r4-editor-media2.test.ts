import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { customPostTypes, mediaAssets, posts, roles, users } from '../../src/server/db/schema.js';
import {
  BLOCK_REGISTRY,
  BLOCK_TYPES,
  INSERTABLE_BLOCKS,
  getBlockDefinition,
  migrateBlockAttrs,
} from '../../src/shared/block-registry.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';
import {
  checkVideoFileName,
  sniffVideo,
  validateVideo,
} from '../../src/server/services/media/video-validator.js';
import {
  backfillMediaChecksums,
  processAndStoreMedia,
} from '../../src/server/services/media/media-service.js';
import { importWxrXml } from '../../src/server/services/importer/wxr-importer.js';
import { ADMIN_LANGUAGES, translate } from '../../src/admin/i18n.js';
import { tinyM4a } from '../helpers/audio-fixtures.js';

/** EBML element with a 1-byte size (payloads here are small). */
function ebml(id: number[], payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from(id), Buffer.from([0x80 | payload.length]), payload]);
}
function tinyWebm(docType = 'webm', trackType = 1, codec = 'V_VP9'): Buffer {
  const header = ebml([0x1a, 0x45, 0xdf, 0xa3], Buffer.concat([
    ebml([0x42, 0x86], Buffer.from([1])),
    ebml([0x42, 0xf7], Buffer.from([1])),
    ebml([0x42, 0xf2], Buffer.from([4])),
    ebml([0x42, 0xf3], Buffer.from([8])),
    ebml([0x42, 0x82], Buffer.from(docType, 'latin1')),
    ebml([0x42, 0x87], Buffer.from([4])),
    ebml([0x42, 0x85], Buffer.from([2])),
  ]));
  const track = ebml([0xae], Buffer.concat([
    ebml([0xd7], Buffer.from([1])),
    ebml([0x83], Buffer.from([trackType])),
    ebml([0x86], Buffer.from(codec, 'latin1')),
  ]));
  const tracks = ebml([0x16, 0x54, 0xae, 0x6b], track);
  const segment = ebml([0x18, 0x53, 0x80, 0x67], tracks);
  return Buffer.concat([header, segment]);
}

describe('round 4 editor/media', () => {
  it('block registry drives the validator: every registered type is known, unknown types refused', () => {
    expect(BLOCK_TYPES).toContain('hero');
    expect(getBlockDefinition('table')?.allowedChildren).toEqual(['tableRow']);
    for (const def of BLOCK_REGISTRY) {
      expect(def.version).toBeGreaterThanOrEqual(1);
      const node = { type: def.name, attrs: def.sampleAttrs ?? {}, content: def.sampleContent ?? [] };
      const wrapped = def.requiredParent === 'tableRow'
        ? [{ type: 'table', content: [{ type: 'tableRow', content: [node] }] }]
        : def.requiredParent === 'table'
          ? [{ type: 'table', content: [node] }]
          : [node];
      const result = validateContentBlocks(wrapped);
      expect(result.valid, def.name).toBe(true);
    }
    expect(validateContentBlocks([{ type: 'nope' }]).valid).toBe(false);
    // Registry attr kinds are enforced generically.
    expect(validateContentBlocks([{ type: 'hero', attrs: { title: 42 } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'button', attrs: { style: 'neon' } }]).valid).toBe(false);
  });

  it('inserter entries come from the registry and every insertable block renders', () => {
    expect(INSERTABLE_BLOCKS.map((b) => b.id)).toEqual([
      'heading', 'list', 'numbered', 'quote', 'image', 'gallery', 'video', 'audio', 'beforeAfter',
      'hero', 'columns', 'button', 'callout', 'table', 'details', 'divider', 'toc',
      'embed', 'form', 'footnote', 'code',
    ]);
    for (const item of INSERTABLE_BLOCKS) expect(BLOCK_TYPES).toContain(item.blockType);
    const html = blocksToHtml([
      { type: 'hero', attrs: { title: 'Hi <b>', subtitle: 'Sub', ctaLabel: 'Go', ctaUrl: '/x' } },
      { type: 'callout', attrs: { variant: 'warning' }, content: [{ type: 'text', text: 'Careful' }] },
    ]);
    expect(html).toContain('Hi &lt;b&gt;');
    expect(html).toContain('mayo-callout-warning');
  });

  it('migrates legacy block attrs to the current version without touching current ones', () => {
    expect(migrateBlockAttrs('hero', { heading: 'Old', text: 'Sub', buttonText: 'Go', buttonUrl: '/y' }))
      .toMatchObject({ title: 'Old', subtitle: 'Sub', ctaLabel: 'Go', ctaUrl: '/y' });
    expect(migrateBlockAttrs('callout', { kind: 'warn' })).toMatchObject({ variant: 'warning' });
    expect(migrateBlockAttrs('button', { text: 'Click', href: '/z', variant: 'ghost' }))
      .toMatchObject({ label: 'Click', url: '/z', style: 'outline' });
    const current = { title: 'Now' };
    expect(migrateBlockAttrs('hero', current)).toEqual(current);
    expect(migrateBlockAttrs('unknown-block', { a: 1 })).toEqual({ a: 1 });
  });

  it('accepts MP4 and WebM video by content and refuses audio-only, matroska and polyglots', () => {
    const mp4 = tinyM4a({ brand: 'isom', compatible: ['isom', 'mp42'], handlers: ['vide', 'soun'] });
    expect(sniffVideo(mp4)).toBe('video/mp4');
    expect(validateVideo(mp4)).toEqual({ ok: true, mime: 'video/mp4', ext: 'mp4' });
    expect(validateVideo(tinyM4a()).ok).toBe(false); // audio only stays audio
    const webm = tinyWebm();
    expect(sniffVideo(webm)).toBe('video/webm');
    expect(validateVideo(webm)).toEqual({ ok: true, mime: 'video/webm', ext: 'webm' });
    expect(validateVideo(tinyWebm('matroska')).ok).toBe(false);
    expect(validateVideo(tinyWebm('webm', 2, 'A_OPUS')).ok).toBe(false);
    expect(validateVideo(Buffer.concat([webm, Buffer.from('<script>alert(1)</script>')])).ok).toBe(false);
    expect(checkVideoFileName('clip.php.mp4', 'video/mp4')).not.toBeNull();
    expect(checkVideoFileName('clip.webm', 'video/mp4')).not.toBeNull();
    expect(checkVideoFileName('clip.mp4', 'video/mp4')).toBeNull();
  });

  it('stores a video upload, lists it as video and backfills checksums for old files', async () => {
    const { db, close } = createDatabase(':memory:');
    runMigrations(db);
    await db.insert(roles).values({ id: 'super-admin', name: 'Super Admin', description: 'All', isSystem: true });
    await db.insert(customPostTypes).values({ id: 'cpt-post', slug: 'post', singularName: 'Post', pluralName: 'Posts', isPublic: true, hasArchive: true, isSystem: true });
    const now = new Date().toISOString();
    await db.insert(users).values({ id: 'u1', username: 'admin', email: 'a@example.com', passwordHash: 'x', displayName: 'Admin', roleId: 'super-admin', createdAt: now, updatedAt: now });
    const files = new Map<string, Buffer>();
    const storage = {
      putObject: async (key: string, body: Buffer) => { files.set(key, body); return `/uploads/${key}`; },
      deleteObject: async (key: string) => { files.delete(key); },
      getObject: async (key: string) => {
        const found = files.get(key);
        if (!found) throw new Error(`missing ${key}`);
        return found;
      },
      getPublicUrl: (key: string) => `/uploads/${key}`,
    };
    const mp4 = tinyM4a({ brand: 'isom', compatible: ['isom', 'mp42'], handlers: ['vide'] });
    const stored = await processAndStoreMedia(db, {
      buffer: mp4, originalName: 'clip.mp4', uploadedBy: 'u1', uploadsDir: '/tmp', storage, declaredMime: 'video/mp4',
    });
    expect(stored.mimeType).toBe('video/mp4');
    expect(stored.checksum).toBe(createHash('sha256').update(mp4).digest('hex'));

    // An old row with no checksum: backfill hashes the stored bytes, dry-run writes nothing.
    files.set('2020/01/old.pdf', Buffer.from('%PDF-old'));
    await db.insert(mediaAssets).values({
      id: 'old1', fileName: '2020/01/old.pdf', originalName: 'old.pdf', mimeType: 'application/pdf',
      fileSize: 8, variantsJson: JSON.stringify({ title: 'Old' }), uploadedBy: 'u1', createdAt: now,
    });
    const dry = await backfillMediaChecksums(db, storage, { dryRun: true });
    expect(dry).toMatchObject({ scanned: 1, filled: 1, dryRun: true });
    let row = await db.select().from(mediaAssets).where(eq(mediaAssets.id, 'old1')).get();
    expect(JSON.parse(row!.variantsJson!).checksum).toBeUndefined();
    const done = await backfillMediaChecksums(db, storage, {});
    expect(done).toMatchObject({ scanned: 1, filled: 1, missing: 0 });
    row = await db.select().from(mediaAssets).where(eq(mediaAssets.id, 'old1')).get();
    const variants = JSON.parse(row!.variantsJson!);
    expect(variants.title).toBe('Old');
    expect(variants.checksum).toBe(createHash('sha256').update(Buffer.from('%PDF-old')).digest('hex'));
    expect(variants.checksumSource).toBe('stored');
    close();
  });

  it('WXR import numbers same-address posts deterministically and never reuses a taken address', async () => {
    const { db, close } = createDatabase(':memory:');
    runMigrations(db);
    await db.insert(roles).values({ id: 'super-admin', name: 'Super Admin', description: 'All', isSystem: true });
    await db.insert(customPostTypes).values({ id: 'cpt-post', slug: 'post', singularName: 'Post', pluralName: 'Posts', isPublic: true, hasArchive: true, isSystem: true });
    const now = new Date().toISOString();
    await db.insert(users).values({ id: 'u1', username: 'admin', email: 'a@example.com', passwordHash: 'x', displayName: 'Admin', roleId: 'super-admin', createdAt: now, updatedAt: now });
    await db.insert(posts).values({
      id: 'p0', postTypeSlug: 'post', title: 'Existing', slug: 'hello-2', contentBlocks: '[]',
      status: 'published', authorId: 'u1', createdAt: now, updatedAt: now,
    });
    const item = (id: number, title: string) => `<item><title>${title}</title><link>https://old.example/post/hello/</link>`
      + `<content:encoded><![CDATA[<p>${title} body</p>]]></content:encoded>`
      + `<wp:post_id>${id}</wp:post_id><wp:post_name>hello</wp:post_name><wp:post_type>post</wp:post_type>`
      + `<wp:status>publish</wp:status><wp:post_date>2024-01-0${id} 10:00:00</wp:post_date></item>`;
    const xml = `<rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>`
      + `<wp:base_blog_url>https://old.example</wp:base_blog_url>${item(1, 'One')}${item(2, 'Two')}${item(3, 'Three')}</channel></rss>`;
    const report = await importWxrXml(db, xml, 'u1');
    expect(report.importedPosts).toBe(3);
    expect(report.renamed).toBe(2);
    const slugs = (await db.select({ slug: posts.slug }).from(posts)).map((r) => r.slug).sort();
    // hello-2 was already taken on the site, so numbering skips it.
    expect(slugs).toEqual(['hello', 'hello-2', 'hello-3', 'hello-4']);
    close();
  });

  it('admin translations fall back to English and interpolate', () => {
    expect(ADMIN_LANGUAGES.map((l) => l.code)).toEqual(['en', 'gu', 'hi']);
    expect(translate('en', 'login.signIn')).toBe('Sign in');
    expect(translate('gu', 'login.signIn')).not.toBe('Sign in');
    expect(translate('hi', 'login.signIn')).not.toBe('Sign in');
    expect(translate('gu', 'login.subtitle', { site: 'My Site' })).toContain('My Site');
    expect(translate('xx', 'login.signIn')).toBe('Sign in');
  });
});
