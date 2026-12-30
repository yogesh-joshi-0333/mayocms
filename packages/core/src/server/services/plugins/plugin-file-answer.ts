/**
 * @module services/plugins/plugin-file-answer.ts
 * @description A text file as the answer of a plugin route (`res.file(name, text)`): an export or a feed.
 * The plugin chooses only the name and the text. The type comes from a fixed list, and the file is always a
 * download in a sandbox, so its content can never run as a page of this site.
 */

import type { Response } from 'express';

const TYPES: Record<string, string> = {
  csv: 'text/csv',
  txt: 'text/plain',
  json: 'application/json',
  xml: 'application/xml',
  ics: 'text/calendar',
};
const NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}\.(csv|txt|json|xml|ics)$/;
export const PLUGIN_FILE_MAX = 10 * 1024 * 1024;

export function sendPluginFile(res: Response, status: unknown, value: unknown): void {
  const { name, text } = (value ?? {}) as { name?: unknown; text?: unknown };
  const ext = typeof name === 'string' ? NAME.exec(name)?.[1] : undefined;
  if (!ext) throw new Error('res.file: the name needs letters, digits, dots or dashes and must end in .csv, .txt, .json, .xml or .ics.');
  if (typeof text !== 'string' || Buffer.byteLength(text) > PLUGIN_FILE_MAX) throw new Error('res.file: the file is larger than 10 MB.');
  res
    .status(typeof status === 'number' ? status : 200)
    .set({
      'Content-Type': `${TYPES[ext]}; charset=utf-8`,
      'Content-Disposition': `attachment; filename="${String(name)}"`,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
    })
    .send(text);
}
