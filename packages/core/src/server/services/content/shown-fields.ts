/**
 * @module services/content/shown-fields.ts
 * @description A post's custom fields ready to print: the label people gave the field and its value as HTML.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import { formatSiteDate } from '../../../shared/site-date.js';
import { execAll } from '../../db/async-adapter.js';
import { getDatabase, schemaFor } from '../../db/client.js';
import { mediaPublicUrl } from '../media/storage-provider.js';
import { getPublicSiteSettings, type PublicRelatedPost } from './public-content-service.js';
import { escapeHtml } from './tiptap-html.js';
import { addressHtml, rowsHtml } from './value-html.js';

export interface ShownField {
  key: string;
  label: string;
  type: string;
  /** Escaped; print it as it is. */
  html: string;
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const postLink = (p: PublicRelatedPost) => `<a href="${escapeHtml(p.url)}">${escapeHtml(p.title)}</a>`;

/** The filled-in fields of a post, in the order of the field list. Raw data (JSON) is for the API and themes only. */
export async function getShownFields(postType: string, values: Record<string, unknown> | null | undefined): Promise<ShownField[]> {
  if (!values || Object.values(values).every(isEmpty)) return [];
  const { db } = getDatabase();
  const { customFieldDefinitions, customPostTypes, mediaAssets } = schemaFor(db);
  const defs = (
    await execAll(
      db
        .select({ key: customFieldDefinitions.fieldKey, label: customFieldDefinitions.fieldLabel, type: customFieldDefinitions.fieldType })
        .from(customFieldDefinitions)
        .innerJoin(customPostTypes, eq(customPostTypes.id, customFieldDefinitions.postTypeId))
        .where(eq(customPostTypes.slug, postType))
        .orderBy(asc(customFieldDefinitions.sortOrder))
    )
  ).filter((d) => d.type !== 'json' && !isEmpty(values[d.key]));

  const mediaIds = defs.filter((d) => d.type === 'media').map((d) => String(values[d.key]));
  const media = new Map(
    mediaIds.length === 0
      ? []
      : (await execAll(db.select({ id: mediaAssets.id, file: mediaAssets.fileName, alt: mediaAssets.altText }).from(mediaAssets).where(inArray(mediaAssets.id, mediaIds)))).map((m) => [m.id, m])
  );
  const site = defs.some((d) => d.type === 'date') ? await getPublicSiteSettings() : null;

  const show = (type: string, label: string, v: unknown): string => {
    switch (type) {
      case 'boolean':
        return v === true || v === 'true' ? 'Yes' : 'No';
      case 'date':
        // A day has no time zone: it must not move to the day before.
        return escapeHtml(formatSiteDate(String(v), { timezone: 'UTC', dateFormat: site?.dateFormat }) || String(v));
      case 'image':
        return addressHtml('media', String(v), label);
      case 'media': {
        const asset = media.get(String(v));
        if (asset) return addressHtml('media', mediaPublicUrl(asset.file), asset.alt || label);
        return /^(?:\/|https?:)/.test(String(v)) ? addressHtml('media', String(v), label) : ''; // an id of a deleted file says nothing
      }
      case 'relation':
        return [v].flat().filter((p): p is PublicRelatedPost => Boolean(p && typeof p === 'object' && 'url' in p)).map(postLink).join(', ');
      case 'repeater': {
        const rows = (Array.isArray(v) ? v : []).filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Object.values(r).every(isEmpty));
        return rowsHtml([...new Set(rows.flatMap((r) => Object.keys(r)))].map((name) => ({ name, label: name })), rows);
      }
      default: {
        const text = Array.isArray(v) ? v.join(', ') : String(v);
        return /^https?:\/\/\S+$/.test(text) ? addressHtml('url', text, label) : escapeHtml(text).replace(/\r?\n/g, '<br>');
      }
    }
  };
  return defs.map((d) => ({ key: d.key, label: d.label, type: d.type, html: show(d.type, d.label, values[d.key]) })).filter((f) => f.html);
}
