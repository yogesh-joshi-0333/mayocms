import { describe, expect, it } from 'vitest';
import { etagFor, ifNoneMatchHits } from '../../src/server/services/cache/conditional.js';
import {
  consentCategoriesFromCookieHeader,
  consentScript,
  parseConsentCategories,
} from '../../src/server/services/plugins/consent.js';
import { llmsText } from '../../src/server/services/content/llms.js';

describe('core public batch units', () => {
  it('matches If-None-Match lists, weak tags and *', () => {
    const etag = etagFor('hello');
    expect(ifNoneMatchHits(etag, etag)).toBe(true);
    expect(ifNoneMatchHits(etag.replace('W/', ''), etag)).toBe(true);
    expect(ifNoneMatchHits(`"other", ${etag}`, etag)).toBe(true);
    expect(ifNoneMatchHits('*', etag)).toBe(true);
    expect(ifNoneMatchHits('"other"', etag)).toBe(false);
    expect(ifNoneMatchHits(undefined, etag)).toBe(false);
    expect(etagFor('hello')).not.toBe(etagFor('hellp'));
  });

  it('parses consent categories, dropping junk and keeping order', () => {
    expect(parseConsentCategories(['marketing', 'analytics', 'junk', 'analytics'])).toEqual(['analytics', 'marketing']);
    expect(parseConsentCategories('functional, nope')).toEqual(['functional']);
    expect(parseConsentCategories(undefined)).toEqual([]);
  });

  it('reads stored categories, with binary fallback for older choices', () => {
    expect(consentCategoriesFromCookieHeader('mayo_consent=declined; mayo_consent_categories=analytics')).toEqual(['analytics']);
    expect(consentCategoriesFromCookieHeader('mayo_consent_categories=none')).toEqual([]);
    expect(consentCategoriesFromCookieHeader('mayo_consent=accepted')).toEqual(['functional', 'analytics', 'marketing']);
    expect(consentCategoriesFromCookieHeader('mayo_consent=declined')).toEqual([]);
    expect(consentCategoriesFromCookieHeader('other=1')).toBeNull();
  });

  it('builds the window.mayoConsent script and safe llms text', () => {
    const script = consentScript('declined', ['analytics']);
    expect(script).toContain('"choice":"declined"');
    expect(script).toContain('"necessary","analytics"');
    expect(script).toContain('mayo-consent');
    expect(consentScript(null, null)).toContain('"choice":null');
    expect(llmsText('A [link]\n title')).toBe('A link title');
  });
});
