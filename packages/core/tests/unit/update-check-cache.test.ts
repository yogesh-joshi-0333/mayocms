import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkForUpdate, resetUpdateCheckCache } from '../../src/server/services/system/system-info.js';

describe('update check caching', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetUpdateCheckCache();
  });

  it('shares one in-flight request and retries a failed check after 15 minutes, not 24 hours', async () => {
    let hits = 0;
    const registry = createServer((_req, res) => {
      hits += 1;
      setTimeout(() => {
        res.statusCode = 503;
        res.end('{}');
      }, 50);
    });
    await new Promise<void>((r) => registry.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(registry.address() as AddressInfo).port}/latest`;
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      const [a, b] = await Promise.all([checkForUpdate(url), checkForUpdate(url)]);
      expect(a.latest).toBeNull();
      expect(b).toEqual(a);
      expect(hits).toBe(1);

      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      await checkForUpdate(url);
      expect(hits).toBe(2);
    } finally {
      registry.close();
    }
  });
});
