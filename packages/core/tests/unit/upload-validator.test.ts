import { describe, expect, it } from 'vitest';
import { checkDeclaredUpload, findPdfActions } from '../../src/server/services/media/upload-validator.js';

describe('checkDeclaredUpload', () => {
  it('accepts matching name and type', () => {
    expect(checkDeclaredUpload('a.JPG', 'image/jpeg', 'image/jpeg')).toBeNull();
    expect(checkDeclaredUpload('a.pdf', 'application/octet-stream', 'application/pdf')).toBeNull();
    expect(checkDeclaredUpload('noext', undefined, 'image/png')).toBeNull();
  });
  it('rejects extension or declared type that contradict the content', () => {
    expect(checkDeclaredUpload('shell.php', 'image/png', 'image/png')).toMatch(/extension/);
    expect(checkDeclaredUpload('a.png', 'text/html', 'image/png')).toMatch(/declared type/);
    expect(checkDeclaredUpload('a.jpg', 'image/jpeg', 'application/pdf')).toMatch(/extension/);
  });
});

describe('findPdfActions', () => {
  it('flags JavaScript, Launch and OpenAction, including hex-escaped names', () => {
    expect(findPdfActions(Buffer.from('%PDF-1.4 /OpenAction 1 0 R /S /JavaScript'))).toEqual(['JavaScript', 'OpenAction']);
    expect(findPdfActions(Buffer.from('%PDF-1.4 /Java#53cript'))).toEqual(['JavaScript']);
    expect(findPdfActions(Buffer.from('%PDF-1.4 /Launch'))).toEqual(['Launch']);
  });
  it('passes a plain PDF', () => {
    expect(findPdfActions(Buffer.from('%PDF-1.4\n/Type /Catalog /Pages 2 0 R\n%%EOF'))).toEqual([]);
  });
});
