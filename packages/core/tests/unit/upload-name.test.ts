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
