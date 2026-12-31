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
const NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}\.(csv|txt|json|xml|ics)$/i;
// Names Windows reserves for devices, with any extension: a download called CON.csv cannot be saved there.
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i;
export const PLUGIN_FILE_MAX = 10 * 1024 * 1024;

export function sendPluginFile(res: Response, status: unknown, value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((k) => k !== 'name' && k !== 'text')) {
    throw new Error('res.file: the answer needs a name and text only.');
  }
  const { name, text } = value as { name?: unknown; text?: unknown };
  const ext = typeof name === 'string' && !name.includes('..') && !WINDOWS_DEVICE.test(name) ? NAME.exec(name)?.[1]?.toLowerCase() : undefined;
  if (!ext) throw new Error('res.file: the name needs letters, digits, dots or dashes and must end in .csv, .txt, .json, .xml or .ics.');
  if (typeof text !== 'string') throw new Error('res.file: the text must be a string.');
  if (Buffer.byteLength(text) > PLUGIN_FILE_MAX) throw new Error('res.file: the file is larger than 10 MB.');
  const code = status === undefined || status === null ? 200 : status;
  // A file answer carries a body: no 1xx, redirect, 204/205 or 304, and nothing outside the real codes.
  if (typeof code !== 'number' || !Number.isInteger(code) || code < 200 || code > 599 || (code >= 300 && code < 400) || code === 204 || code === 205) {
    throw new Error('res.file: the status must be a whole HTTP status code from 200 to 599, other than a redirect or a no-body code.');
  }
  res
    .status(code)
    .set({
      'Content-Type': `${TYPES[ext]}; charset=utf-8`,
      'Content-Disposition': `attachment; filename="${String(name)}"`,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      // An export can hold private data behind the route's own auth: never a shared cache.
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    })
    .send(text);
}
