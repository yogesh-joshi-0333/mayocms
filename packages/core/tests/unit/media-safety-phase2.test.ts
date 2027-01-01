import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import {
  checkDeclaredUpload,
  findPdfActions,
  looksLikeSvg,
  pdfHasTrailingData,
  pdfUnscannableReason,
  scanPdfActiveContent,
} from '../../src/server/services/media/upload-validator.js';
import { storageContentDisposition, uploadResponseHeaders } from '../../src/server/services/media/upload-headers.js';
import { sanitizeSvg } from '../../src/server/services/media/svg-sanitizer.js';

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

describe('compressed PDF streams (task 29 leftover)', () => {
  const pdfWithStream = (dict: string, body: Buffer) =>
    Buffer.concat([
      Buffer.from(`%PDF-1.5\n5 0 obj\n<< ${dict} /Length ${body.length} >>\nstream\n`),
      body,
      Buffer.from('\nendstream\nendobj\n%%EOF\n'),
    ]);
  it('finds actions hidden in a FlateDecode object stream', () => {
    const hidden = deflateSync(Buffer.from('6 0 << /OpenAction 7 0 R /S /JavaScript /JS (app.alert(1)) >>'));
    const pdf = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', hidden);
    expect(pdf.includes('/OpenAction')).toBe(false); // really hidden from a raw scan
    expect(findPdfActions(pdf)).toEqual(expect.arrayContaining(['JavaScript', 'JS', 'OpenAction']));
    expect(pdfUnscannableReason(pdf)).toBeNull();
  });
  it('a clean compressed content stream passes, hex-escaped names inside still count', () => {
    const clean = pdfWithStream('/Filter /FlateDecode', deflateSync(Buffer.from('BT /F1 12 Tf (Hello) Tj ET')));
    expect(scanPdfActiveContent(clean)).toEqual({ actions: [], unscannable: null });
    const escaped = pdfWithStream('/Type /ObjStm /Filter /FlateDecode', deflateSync(Buffer.from('<< /Open#41ction 1 0 R >>')));
    expect(findPdfActions(escaped)).toContain('OpenAction');
  });
  it('reports object streams it cannot open instead of waving them through', () => {
    const broken = pdfWithStream('/Type /ObjStm /Filter /FlateDecode', Buffer.from('not zlib at all'));
    expect(pdfUnscannableReason(broken)).toMatch(/cannot be opened/);
    const other = pdfWithStream('/Type /ObjStm /Filter /LZWDecode', Buffer.from('whatever'));
    expect(pdfUnscannableReason(other)).toMatch(/cannot open/);
    // An image stream with another filter hides no dictionaries: no complaint.
    const image = pdfWithStream('/Type /XObject /Subtype /Image /Filter /DCTDecode', Buffer.from('jpegbytes'));
    expect(pdfUnscannableReason(image)).toBeNull();
  });
  it('storage disposition: PDF inline, SVG attachment, images untouched', () => {
    expect(storageContentDisposition('2026/12/doc.pdf')).toBe('inline');
    expect(storageContentDisposition('2026/12/logo.svg')).toBe('attachment');
    expect(storageContentDisposition('2026/12/pic.webp')).toBeNull();
    expect(uploadResponseHeaders('x.svg')['Content-Disposition']).toBe('attachment');
  });
});

describe('compressed PDF streams: dictionary-aware scanning', () => {
  const pdfWithStream = (dict: string, body: Buffer, before = '') =>
    Buffer.concat([
      Buffer.from(`%PDF-1.5\n${before}5 0 obj\n<< ${dict} /Length ${body.length} >>\nstream\n`),
      body,
      Buffer.from('\nendstream\nendobj\n%%EOF\n'),
    ]);
  const hidden = deflateSync(Buffer.from('6 0 << /OpenAction 7 0 R /S /JavaScript /JS (app.alert(1)) >>'));

  it('finds actions when a nested dictionary follows the filter', () => {
    const pdf = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /DecodeParms << /Predictor 1 >>', hidden);
    expect(findPdfActions(pdf)).toEqual(expect.arrayContaining(['JavaScript', 'OpenAction']));
    expect(pdfUnscannableReason(pdf)).toBeNull();
  });

  it('finds actions when the stream dictionary is longer than a small window', () => {
    const pdf = pdfWithStream(`/Type /ObjStm /Filter /FlateDecode /Pad (${'a'.repeat(3000)})`, hidden);
    expect(findPdfActions(pdf)).toEqual(expect.arrayContaining(['JavaScript', 'OpenAction']));
  });

  it('is not thrown off by the word stream inside an earlier string', () => {
    const pdf = pdfWithStream('/Type /ObjStm /Filter /FlateDecode', hidden, '1 0 obj (stream) endobj\n');
    expect(findPdfActions(pdf)).toEqual(expect.arrayContaining(['JavaScript', 'OpenAction']));
  });

  it('treats an object-stream-shaped dictionary as one even without /Type', () => {
    const flate = pdfWithStream('/N 1 /First 4 /Filter /FlateDecode', hidden);
    expect(findPdfActions(flate)).toEqual(expect.arrayContaining(['OpenAction']));
    const lzw = pdfWithStream('/N 1 /First 4 /Filter /LZWDecode', Buffer.from('whatever'));
    expect(pdfUnscannableReason(lzw)).toMatch(/cannot open/);
  });

  it('reports object streams it cannot fully open: predictor rows and chained filters', () => {
    const predictor = pdfWithStream('/Type /ObjStm /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 20 >>', hidden);
    expect(pdfUnscannableReason(predictor)).toMatch(/predictor/i);
    const chained = pdfWithStream('/Type /ObjStm /Filter [/ASCII85Decode /FlateDecode]', hidden);
    expect(pdfUnscannableReason(chained)).toMatch(/cannot open/);
  });

  it('reports object streams whose filter is an indirect reference instead of waving them through', () => {
    // /Filter 6 0 R: the filter name lives in another object, so the stream
    // dictionary alone does not say how the bytes are packed. Treating an
    // unparsed filter as "stored plain" would let the hidden actions pass.
    const indirect = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter 6 0 R', hidden, '6 0 obj /FlateDecode endobj\n');
    expect(pdfUnscannableReason(indirect)).toMatch(/cannot open/);
    const inArray = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter [6 0 R]', hidden, '6 0 obj /FlateDecode endobj\n');
    expect(pdfUnscannableReason(inArray)).toMatch(/cannot open/);
    const mixed = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter [/FlateDecode 6 0 R]', hidden, '6 0 obj /LZWDecode endobj\n');
    expect(pdfUnscannableReason(mixed)).toMatch(/cannot open/);
    const empty = pdfWithStream('/Type /ObjStm /N 1 /First 4 /Filter []', hidden);
    expect(pdfUnscannableReason(empty)).toMatch(/cannot open/);
    // A malformed token before /Filter must not hide it: the dictionary
    // cannot be read to its end, so the stream is reported, not plain.
    const malformed = pdfWithStream('/Type /ObjStm /N 1 /First 4 ) /Filter /FlateDecode', hidden);
    expect(pdfUnscannableReason(malformed)).toMatch(/cannot open/);
    const malformedParms = pdfWithStream('/Type /ObjStm /Filter /FlateDecode ) /DecodeParms << /Predictor 12 >>', hidden);
    expect(pdfUnscannableReason(malformedParms)).toMatch(/cannot open/);
    // A plain object stream (no /Filter at all) is still read by the raw scan.
    const plain = pdfWithStream('/Type /ObjStm /N 1 /First 4', Buffer.from('6 0 << /Type /Catalog >>'));
    expect(scanPdfActiveContent(plain)).toEqual({ actions: [], unscannable: null });
  });

  it('reports object streams whose decode parameters are an indirect reference', () => {
    // An indirect /DecodeParms can carry a predictor the dictionary does not
    // show, so the inflated bytes cannot be trusted as plain text.
    const indirect = pdfWithStream('/Type /ObjStm /Filter /FlateDecode /DecodeParms 6 0 R', hidden, '6 0 obj << /Predictor 12 /Columns 20 >> endobj\n');
    expect(pdfUnscannableReason(indirect)).toMatch(/cannot check/);
    const indirectPredictor = pdfWithStream('/Type /ObjStm /Filter /FlateDecode /DecodeParms << /Predictor 1 0 R /Columns 20 >>', hidden);
    expect(pdfUnscannableReason(indirectPredictor)).toMatch(/predictor/i);
    // Direct null parameters are ordinary and stay readable.
    const nullParms = pdfWithStream('/Type /ObjStm /Filter /FlateDecode /DecodeParms null', hidden);
    expect(findPdfActions(nullParms)).toEqual(expect.arrayContaining(['JavaScript', 'OpenAction']));
    expect(pdfUnscannableReason(nullParms)).toBeNull();
  });

  it('does not flag action words that are only drawn text in a content stream', () => {
    const content = pdfWithStream('/Filter /FlateDecode', deflateSync(Buffer.from('BT (/JavaScript /OpenAction) Tj ET')));
    expect(scanPdfActiveContent(content)).toEqual({ actions: [], unscannable: null });
  });

  it('flags embedded-file entries /EF and associated files /AF', () => {
    expect(findPdfActions(Buffer.from('%PDF-1.5 /Type /Filespec /EF << /F 6 0 R >> %%EOF'))).toContain('EF');
    expect(findPdfActions(Buffer.from('%PDF-1.5 /AF [6 0 R] %%EOF'))).toContain('AF');
  });
});

describe('declared type must match content (audio exemption is name-only)', () => {
  it('refuses an image or PDF declared as audio under a non-audio name', () => {
    expect(checkDeclaredUpload('shell.php.jpg', 'audio/mpeg', 'image/jpeg')).toMatch(/second, unsafe extension/);
    expect(checkDeclaredUpload('photo.jpg', 'audio/mpeg', 'image/jpeg')).toMatch(/declared type/);
    expect(checkDeclaredUpload('doc.pdf', 'audio/mpeg', 'application/pdf')).toMatch(/declared type/);
  });
  it('still stores an image sent under an audio name as the image it is', () => {
    expect(checkDeclaredUpload('pic.mp3', 'audio/mpeg', 'image/png')).toBeNull();
  });
});

describe('looksLikeSvg routing edges', () => {
  it('accepts a self-closing root, a namespaced root and a doctype with an internal subset', () => {
    expect(looksLikeSvg(Buffer.from('<svg/>'))).toBe(true);
    expect(looksLikeSvg(Buffer.from('<svg:svg xmlns:svg="http://www.w3.org/2000/svg"></svg:svg>'))).toBe(true);
    expect(looksLikeSvg(Buffer.from('<!DOCTYPE svg [ <!ENTITY x "y"> ]><svg></svg>'))).toBe(true);
  });
});

describe('upload headers edges', () => {
  it('svgz gets the sandbox CSP as well as the download disposition', () => {
    const h = uploadResponseHeaders('2026/12/logo.svgz');
    expect(h['Content-Security-Policy']).toContain('sandbox');
    expect(h['Content-Disposition']).toBe('attachment');
  });
  it('a dotted folder does not invent an extension for an extensionless file', () => {
    const h = uploadResponseHeaders('2026.12/photo');
    expect(h['Content-Security-Policy']).toBeUndefined();
    expect(h['X-Content-Type-Options']).toBe('nosniff');
  });
});

describe('SVG sanitizer policy edges', () => {
  it('keeps presentation styles and drops layout styles', () => {
    const out = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" style="fill:#f00;position:fixed;inset:0;z-index:9999"/></svg>'
    ));
    expect(out!.svg).toContain('fill:#f00');
    expect(out!.svg).not.toContain('position');
    expect(out!.svg).not.toContain('z-index');
  });
  it('strips XML-invalid control characters from text and attributes', () => {
    const out = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><text aria-label="a&#1;b">&#0;&#2;hi</text></svg>'
    ));
    expect(out!.svg).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    expect(out!.svg).toContain('hi');
  });
  it('drops url() values outside the paint attributes too', () => {
    const out = sanitizeSvg(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="url(https://evil.example)">x</text></svg>'
    ));
    expect(out!.svg).not.toContain('evil.example');
  });
});

describe('compressed PDF streams: malformed neighbours', () => {
  it('still finds an object stream after an unclosed dictionary and string', () => {
    const hidden = deflateSync(Buffer.from('6 0 << /OpenAction 7 0 R /S /JavaScript >>'));
    const pdf = Buffer.concat([
      Buffer.from('%PDF-1.5\n1 0 obj << /Type /Catalog\n2 0 obj (unclosed\n'),
      Buffer.from(`5 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length ${hidden.length} >>\nstream\n`),
      hidden,
      Buffer.from('\nendstream\nendobj\n%%EOF\n'),
    ]);
    expect(findPdfActions(pdf)).toEqual(expect.arrayContaining(['JavaScript', 'OpenAction']));
  });
});
