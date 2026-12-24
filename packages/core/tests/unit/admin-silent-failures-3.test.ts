import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const view = (name: string) => readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'views', name), 'utf8');

// R5 empty/error states, slice 4: plugins and webhooks must not fail silently.
describe('admin plugins and webhooks show failures (R5)', () => {
  it('webhooks: a failed delivery log load shows an error, not "Nothing sent yet"', () => {
    const src = view('WebhooksView.tsx');
    expect(src).toContain("'Could not load the delivery log.'");
    expect(src).toContain('role="alert"');
  });

  it('plugins: toggle, delete and settings report a network failure', () => {
    const src = view('PluginsView.tsx');
    expect(src.match(/setError\(NETWORK_ERROR\)/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
