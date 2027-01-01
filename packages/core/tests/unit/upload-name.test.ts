import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fixUploadFileName } from '../../src/server/services/media/upload-name.js';

describe('fixUploadFileName', () => {
  it('restores UTF-8 names that arrive as Latin-1', () => {
    const wire = Buffer.from('બ્રેડ.jpg', 'utf8').toString('latin1');
    expect(fixUploadFileName(wire)).toBe('બ્રેડ.jpg');
  });
  it('leaves plain, already-correct and real Latin-1 names alone', () => {
    expect(fixUploadFileName('photo.jpg')).toBe('photo.jpg');
    expect(fixUploadFileName('બ્રેડ.jpg')).toBe('બ્રેડ.jpg');
    expect(fixUploadFileName('café.jpg')).toBe('café.jpg');
  });
});

describe('upload file names everywhere (U38)', () => {
  it('the generic import fixes names too, not only the media library', () => {
    const src = readFileSync(new URL('../../src/server/routes/import-generic.ts', import.meta.url), 'utf8');
    expect(src).toContain('fixUploadFileName(');
  });
});
