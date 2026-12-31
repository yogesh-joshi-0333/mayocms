import { describe, expect, it } from 'vitest';
import { slugifyImportedSlug, slugifyText } from '../../src/server/services/slugify.js';

describe('slugifyText (QA U5)', () => {
  it('writes Gujarati titles in Latin letters', () => {
    expect(slugifyText('તાજી બ્રેડ: સવારે 7 વાગ્યે')).toBe('taji-bred-savare-7-vagye');
    expect(slugifyText('બ્રેડ')).toBe('bred');
    expect(slugifyText('ગુજરાત')).toBe('gujarat');
  });
  it('writes Hindi titles in Latin letters', () => {
    expect(slugifyText('ताज़ी रोटी')).toBe('taji-roti');
    expect(slugifyText('नमस्ते दुनिया')).toBe('namaste-duniya');
  });
  it('drops accents and keeps plain English as before', () => {
    expect(slugifyText('Café Crème')).toBe('cafe-creme');
    expect(slugifyText('Hello, World!')).toBe('hello-world');
  });
  it('decodes percent-encoded Gujarati slugs from WordPress exports', () => {
    const encoded = encodeURIComponent('તાજી-બ્રેડ');
    expect(slugifyImportedSlug(encoded, 'ignored')).toBe('taji-bred');
    expect(slugifyImportedSlug('તાજી બ્રેડ', '')).toBe('taji-bred');
    expect(slugifyImportedSlug('https://old.example/2024/01/' + encoded + '/', '')).toBe('taji-bred');
    expect(slugifyImportedSlug('%e0%a4', 'ગુજરાત')).toBe('gujarat');
    expect(slugifyText('ૐ શાંતિ ૧૨૩')).toBe('om-shanti-123');
  });
  it('returns empty for emoji so the caller picks a fallback', () => {
    expect(slugifyText('😀')).toBe('');
  });
});
