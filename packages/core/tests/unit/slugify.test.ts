import { describe, expect, it } from 'vitest';
import { slugifyText } from '../../src/server/services/slugify.js';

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
  it('returns empty for emoji so the caller picks a fallback', () => {
    expect(slugifyText('😀')).toBe('');
  });
});
