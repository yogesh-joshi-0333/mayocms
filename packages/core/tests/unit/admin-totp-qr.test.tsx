import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QrCode } from '../../src/admin/components/TwoFactorCard.js';

describe('two-factor QR code', () => {
  it('is drawn in the page as black on white with a quiet edge, and does not carry the secret as text', () => {
    const text = 'otpauth://totp/Bakery:asha?secret=JBSWY3DPEHPK3PXP&issuer=Bakery';
    const html = renderToStaticMarkup(createElement(QrCode, { text }));
    expect(html).toMatch(/^<svg/);
    expect(html).toContain('role="img"');
    expect(html).toContain('d="M4 4h1v1h-1z'); // the corner mark starts after four empty modules
    expect(html).not.toContain('JBSWY3DPEHPK3PXP');
    expect(html).not.toMatch(/https?:|<img/);
    expect(renderToStaticMarkup(createElement(QrCode, { text: `${text}2` }))).not.toBe(html);
  });
});
