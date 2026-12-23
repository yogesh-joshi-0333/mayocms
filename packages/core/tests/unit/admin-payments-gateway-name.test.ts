import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paidVia } from '../../src/admin/payment-labels.js';

describe('admin Payments screen shows which gateway took the order (R2.1 slice 5)', () => {
  it('names the built-in providers', () => {
    expect(paidVia({ provider: 'stripe', gateway: null })).toBe('Stripe');
    expect(paidVia({ provider: 'razorpay', gateway: null })).toBe('Razorpay');
    expect(paidVia({})).toBe('Stripe');
  });

  it('shows a plugin gateway as <plugin>/<id>', () => {
    expect(paidVia({ provider: 'gateway', gateway: 'acme-pay/card' })).toBe('plugin gateway acme-pay/card');
    expect(paidVia({ provider: 'gateway', gateway: null })).toBe('plugin gateway');
  });

  it('the orders table renders it', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'views', 'PaymentsView.tsx'), 'utf8');
    expect(src).toContain('via {paidVia(o)}');
  });
});
