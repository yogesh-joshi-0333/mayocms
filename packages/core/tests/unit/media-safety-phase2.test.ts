import { describe, expect, it } from 'vitest';
import {
  checkDeclaredUpload,
  findPdfActions,
  looksLikeSvg,
  pdfHasTrailingData,
} from '../../src/server/services/media/upload-validator.js';
import { uploadResponseHeaders } from '../../src/server/services/media/upload-headers.js';

// Phase 2 (#29, SEC-009/010): upload content checks and safe serving headers.
describe('findPdfActions (wider key set)', () => {
  it('flags XFA, form submit/import, remote goto, rendition and embedded-file name trees', () => {
    for (const key of ['XFA', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE', 'Rendition', 'EmbeddedFiles', 'Sound', 'Movie']) {
      expect(findPdfActions(Buffer.from(`%PDF-1.4 /${key} 1 0 R`)), key).toContain(key);
    }
  });
  it('does not flag ordinary form/link keys', () => {
    expect(findPdfActions(Buffer.from('%PDF-1.4 /AcroForm 1 0 R /URI (https://example.test) /Annots []'))).toEqual([]);
  });
});

describe('pdfHasTrailingData', () => {
  it('accepts a PDF ending at %%EOF (with trailing whitespace/newlines)', () => {
    expect(pdfHasTrailingData(Buffer.from('%PDF-1.4\nbody\n%%EOF\n'))).toBe(false);
    expect(pdfHasTrailingData(Buffer.from('%PDF-1.4\n%%EOF\n%PDF-1.4 incremental\n%%EOF\r\n'))).toBe(false);
  });
  it('flags payload appended after the last %%EOF and a missing %%EOF', () => {
    expect(pdfHasTrailingData(Buffer.from('%PDF-1.4\n%%EOF\n<script>alert(1)</script>'))).toBe(true);
    expect(pdfHasTrailingData(Buffer.from('%PDF-1.4\nno end marker'))).toBe(true);
  });
});

describe('looksLikeSvg', () => {
  it('detects SVG with or without an XML prolog, BOM and leading whitespace', () => {
    expect(looksLikeSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe(true);
    expect(looksLikeSvg(Buffer.from('<?xml version="1.0"?>\n<!-- c --><svg></svg>'))).toBe(true);
    expect(looksLikeSvg(Buffer.from('﻿  <SVG viewBox="0 0 1 1"></SVG>'))).toBe(true);
  });
  it('does not flag other content', () => {
    expect(looksLikeSvg(Buffer.from('%PDF-1.4'))).toBe(false);
    expect(looksLikeSvg(Buffer.from('<html><body><svg></svg></body></html>'))).toBe(false);
  });
});

describe('checkDeclaredUpload risky inner extension', () => {
  it('refuses shell.php.jpg / page.html.png style names', () => {
    expect(checkDeclaredUpload('shell.php.jpg', 'image/jpeg', 'image/jpeg')).toMatch(/second, unsafe extension/);
    expect(checkDeclaredUpload('page.html.png', 'image/png', 'image/png')).toMatch(/second, unsafe extension/);
    expect(checkDeclaredUpload('doc.svg.pdf', 'application/pdf', 'application/pdf')).toMatch(/second, unsafe extension/);
  });
  it('still accepts ordinary dotted names', () => {
    expect(checkDeclaredUpload('my.holiday.photo.jpg', 'image/jpeg', 'image/jpeg')).toBeNull();
    expect(checkDeclaredUpload('archive.tar.png', 'image/png', 'image/png')).toBeNull();
  });
});

describe('uploadResponseHeaders', () => {
  it('every upload gets nosniff', () => {
    for (const p of ['a/b/photo.webp', 'a/b/doc.pdf', 'a/b/ep.mp3', 'a/b/pic-original.gif']) {
      expect(uploadResponseHeaders(p)['X-Content-Type-Options'], p).toBe('nosniff');
    }
  });
  it('images get a sandbox CSP so a polyglot cannot run as a page', () => {
    expect(uploadResponseHeaders('2026/12/x-original.gif')['Content-Security-Policy']).toContain('sandbox');
    expect(uploadResponseHeaders('2026/12/x.webp')['Content-Security-Policy']).toContain("default-src 'none'");
  });
  it('PDFs open inline (no forced download) and keep the browser viewer working', () => {
    const h = uploadResponseHeaders('2026/12/doc.PDF');
    expect(h['Content-Disposition']).toBe('inline');
    expect(h['Content-Security-Policy']).toBeUndefined();
  });
  it('audio is left playable (nosniff only)', () => {
    const h = uploadResponseHeaders('2026/12/ep.m4a');
    expect(h['Content-Security-Policy']).toBeUndefined();
    expect(h['Content-Disposition']).toBeUndefined();
  });
});
