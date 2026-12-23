import { describe, it, expect } from 'vitest';
import { htmlToText, sanitizeEmailHtml } from '../../src/server/services/email/email-html.js';
import { buildMimeMessage } from '../../src/server/services/email/mailer.js';

describe('HTML email (R2.2)', () => {
  it('sanitises email HTML: no scripts, styles, images or handlers; relative links lose their href', () => {
    const out = sanitizeEmailHtml('<style>p{}</style><p style="color:red" onmouseover="x()">Hi <a href="/account">account</a> <a href="//evil.test">x</a> <a href="mailto:a@b.test">mail</a></p><img src="https://t.test/p.gif"><form><input></form>');
    expect(out).toBe('<p>Hi <a>account</a> <a>x</a> <a href="mailto:a@b.test" rel="noopener noreferrer">mail</a></p>');
    expect(sanitizeEmailHtml('<img src="https://t.test/p.gif"><script>a()</script>')).toBe('');
  });

  it('builds a readable plain-text twin', () => {
    expect(htmlToText('<h2>Order</h2><ul><li>Tea &amp; cake</li><li>Bread</li></ul><p>See <a href="https://s.test/o?a=1&amp;b=2">your order</a> or <a href="https://s.test">https://s.test</a><br />Bye</p>')).toBe(
      'Order\n\n- Tea & cake\n- Bread\n\nSee your order (https://s.test/o?a=1&b=2) or https://s.test\nBye'
    );
  });

  it('sends multipart/alternative with base64 text and HTML parts when html is given', () => {
    const raw = buildMimeMessage('Site <site@s.test>', { to: 'a@b.test', subject: 'Hi', text: 'Plain', html: '<p>Rich</p>' });
    const boundary = raw.match(/Content-Type: multipart\/alternative; boundary="([^"]+)"/)?.[1];
    expect(boundary).toMatch(/^mayo-[0-9a-f]{24}$/);
    const parts = raw.split(`--${boundary}`);
    expect(parts).toHaveLength(4);
    expect(parts[3]?.trim()).toBe('--');
    const decode = (part: string) => Buffer.from(part.split('\r\n\r\n')[1] ?? '', 'base64').toString('utf8');
    expect(parts[1]).toContain('Content-Type: text/plain; charset=utf-8');
    expect(decode(parts[1] ?? '')).toBe('Plain');
    expect(parts[2]).toContain('Content-Type: text/html; charset=utf-8');
    expect(decode(parts[2] ?? '')).toBe('<p>Rich</p>');
    expect(buildMimeMessage('s@s.test', { to: 'a@b.test', subject: 'Hi', text: 'Plain' })).toContain('Content-Type: text/plain; charset=utf-8');
  });
});
