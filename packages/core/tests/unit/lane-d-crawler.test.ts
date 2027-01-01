import { describe, expect, it } from 'vitest';
import { aiTxt, isBlockedAiCrawler } from '../../src/shared/seo.js';

// Lane D task 128: per-crawler choices beyond robots.txt.
describe('per-crawler choices beyond robots.txt (128)', () => {
  it('ai.txt names a blocked crawler even when AI crawlers are allowed in general', () => {
    const txt = aiTxt(true, true, ['GPTBot']);
    expect(txt).toContain('User-Agent: *\nAllow: /');
    expect(txt).toContain('User-Agent: GPTBot\nDisallow: /');
    expect(txt).not.toContain('ClaudeBot');
  });

  it('ai.txt stays a blanket answer when nobody is blocked one by one', () => {
    expect(aiTxt(true, true)).not.toContain('Disallow');
    expect(aiTxt(true, false, ['GPTBot'])).toContain('User-Agent: *\nDisallow: /');
  });

  it('recognises a blocked crawler by user agent, and only that crawler', () => {
    expect(isBlockedAiCrawler('Mozilla/5.0 (compatible; GPTBot/1.2)', true, ['GPTBot'])).toBe(true);
    expect(isBlockedAiCrawler('Mozilla/5.0 (compatible; ClaudeBot/1.0)', true, ['GPTBot'])).toBe(false);
    expect(isBlockedAiCrawler('Mozilla/5.0', true, ['GPTBot'])).toBe(false);
    expect(isBlockedAiCrawler(undefined, true, ['GPTBot'])).toBe(false);
    // The general switch off blocks every known AI crawler.
    expect(isBlockedAiCrawler('ClaudeBot/1.0', false, [])).toBe(true);
    // A name inside another word is not the crawler.
    expect(isBlockedAiCrawler('NotGPTBotAgent/1.0', true, ['GPTBot'])).toBe(false);
  });
});

