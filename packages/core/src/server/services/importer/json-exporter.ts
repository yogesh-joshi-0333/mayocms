import { asc, gt } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { isSecretSettingKey } from '../shared/secret-settings.js';
import { withoutPostPasswords } from './wxr-importer.js';

export interface JsonChunkOptions {
  /** Posts read from the database per step (default 200). */
  pageSize?: number;
  /** Version written into `meta` (the route passes its API version). */
  version?: string;
}

/**
 * The Mayo JSON export (`mayo-export-v1`) in parts: the small tables first, then the posts
 * `pageSize` at a time, then the closing braces. Joined, the parts are one JSON document of the
 * same shape the route always sent. Only one page of posts is in memory at once.
 * Posts are read in the order of their id; password hashes and secret settings are left out.
 */
export async function* exportJsonChunks(db: MayoDB, options: JsonChunkOptions = {}): AsyncGenerator<string> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? 200));
  const { customPostTypes, forms, menus, posts, siteSettings, terms } = schemaFor(db);
  const [postTypes, allTerms, allMenus, allForms, settings] = await Promise.all([
    execAll(db.select().from(customPostTypes)),
    execAll(db.select().from(terms)),
    execAll(db.select().from(menus)),
    execAll(db.select().from(forms)),
    execAll(db.select().from(siteSettings)),
  ]);

  yield (
    '{"success":true,"data":{' +
    `"exportedAt":${JSON.stringify(new Date().toISOString())},` +
    '"format":"mayo-export-v1",' +
    `"postTypes":${JSON.stringify(postTypes)},` +
    `"terms":${JSON.stringify(allTerms)},` +
    '"posts":['
  );

  let first = true;
  let lastId: string | null = null;
  for (;;) {
    const page: Array<typeof posts.$inferSelect> = await execAll(
      db
        .select()
        .from(posts)
        .where(lastId === null ? undefined : gt(posts.id, lastId))
        .orderBy(asc(posts.id))
        .limit(pageSize)
    );
    if (page.length === 0) break;
    lastId = page[page.length - 1]!.id;
    const text = withoutPostPasswords(page).map((row) => JSON.stringify(row)).join(',');
    yield (first ? '' : ',') + text;
    first = false;
  }

  yield (
    '],' +
    `"menus":${JSON.stringify(allMenus)},` +
    `"forms":${JSON.stringify(allForms)},` +
    `"settings":${JSON.stringify(settings.filter((row) => !isSecretSettingKey(row.key)))}` +
    '},' +
    `"meta":${JSON.stringify({ timestamp: new Date().toISOString(), version: options.version })}}`
  );
}
