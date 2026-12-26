import { describe, expect, it } from 'vitest';
import { isPrivateOrReservedIp, safePluginFetch } from '../../src/server/services/plugins/plugin-http.js';

describe('plugin-http SSRF & allowlist guards', () => {
  const allowExampleCom = (perm: string) => {
    if (perm !== 'http:fetch:example.com') {
      throw new Error(`Plugin lacks permission "${perm}".`);
    }
  };

  it('allows ctx.http.fetch to allowlisted public host and denies ungranted hosts', async () => {
    const res = await safePluginFetch('https://example.com/data', allowExampleCom, {
      lookup: async () => [{ address: '93.184.216.34' }],
      fetchFn: async () => new Response('ok', { status: 200 }),
    });
    expect(res).toEqual({ status: 200, body: 'ok' });

    await expect(
      safePluginFetch('https://other.example.com/data', allowExampleCom, {
        lookup: async () => [{ address: '93.184.216.34' }],
        fetchFn: async () => new Response('ok', { status: 200 }),
      })
    ).rejects.toThrow('lacks permission');
  });

  it('blocks the reserved IPv4 ranges of the special-purpose registry', () => {
    for (const ip of ['192.0.0.1', '192.0.2.10', '192.31.196.5', '192.52.193.5', '192.88.99.1', '192.175.48.1', '198.51.100.7', '203.0.113.9']) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }
    expect(isPrivateOrReservedIp('192.1.0.1')).toBe(false);
    expect(isPrivateOrReservedIp('198.51.101.1')).toBe(false);
  });

  it('blocks private, loopback, and link-local IPs after DNS resolution even when allowlisted', async () => {
    const blockedIps = [
      '127.0.0.1',
      '127.255.0.1',
      '::1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.10',
      '169.254.169.254',
      'fc00::1',
      'fd12:3456::1',
      '::ffff:127.0.0.1',
      '100.64.0.1',
      '100.127.255.254',
      '198.18.0.1',
      '198.19.255.254',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
      'fe80::1',
      'ff02::1',
    ];

    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
      await expect(
        safePluginFetch('https://example.com/ssrf', allowExampleCom, {
          lookup: async () => [{ address: ip }],
          fetchFn: async () => {
            throw new Error('fetch should not be called');
          },
        })
      ).rejects.toThrow(/SSRF blocked/i);
    }

    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('172.32.0.1')).toBe(false);
    // IPv6 forms that embed or reach internal IPv4 hosts; normal global IPv6 stays allowed.
    for (const ip of ['::127.0.0.1', '::7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:0:4136:e378::1', '100::1']) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('refuses redirects to a different host', async () => {
    await expect(
      safePluginFetch('https://example.com/start', allowExampleCom, {
        lookup: async () => [{ address: '93.184.216.34' }],
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://evil.example.com/steal' },
          }),
      })
    ).rejects.toThrow(/different host/i);
  });
});

describe('plugin-http methods, headers, body', () => {
  const allow = () => undefined;
  const lookup = async () => [{ address: '93.184.216.34' }];
  it('sends POST with body and headers', async () => {
    let seen: { method?: string; body?: unknown; headers?: unknown } = {};
    const res = await safePluginFetch('https://example.com/pay', allow, {
      lookup,
      fetchFn: async (_u, init) => { seen = init as never; return new Response('done', { status: 201 }); },
    }, { method: 'post', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
    expect(res).toEqual({ status: 201, body: 'done' });
    expect(seen.method).toBe('POST');
    expect(seen.body).toBe('{"a":1}');
  });
  it('does not follow redirects for POST', async () => {
    const res = await safePluginFetch('https://example.com/pay', allow, {
      lookup,
      fetchFn: async () => new Response('', { status: 302, headers: { location: 'https://example.com/x' } }),
    }, { method: 'POST', body: 'x' });
    expect(res.status).toBe(302);
  });
  it('rejects unsafe init', async () => {
    const o = { lookup, fetchFn: async () => new Response('') };
    await expect(safePluginFetch('https://example.com/', allow, o, { method: 'TRACE' })).rejects.toThrow('not allowed');
    await expect(safePluginFetch('https://example.com/', allow, o, { method: 'POST', headers: { Host: 'evil' } })).rejects.toThrow('not allowed');
    await expect(safePluginFetch('https://example.com/', allow, o, { method: 'POST', headers: { 'X-A': 'a\r\nB: c' } })).rejects.toThrow('Invalid value');
    await expect(safePluginFetch('https://example.com/', allow, o, { body: 'x' })).rejects.toThrow('GET');
    await expect(safePluginFetch('https://example.com/', allow, o, { method: 'POST', body: 'x'.repeat(1024 * 1024 + 1) })).rejects.toThrow('larger');
  });

  it('injects {{secret:name}} into headers and body without exposing the value, and fails closed', async () => {
    const seen: Array<{ headers: unknown; body: unknown }> = [];
    const opts = {
      lookup: async () => [{ address: '93.184.216.34' }],
      fetchFn: (async (_u: string, init: { headers: unknown; body: unknown }) => {
        seen.push({ headers: init.headers, body: init.body });
        return new Response('ok', { status: 200 });
      }) as unknown as typeof fetch,
      resolveSecret: async (n: string) => (n === 'api-key' ? 'sk_live_123' : null),
    };
    const res = await safePluginFetch('https://example.com/pay', allow, opts, {
      method: 'POST',
      headers: { Authorization: 'Bearer {{secret:api-key}}' },
      body: '{"k":"{{secret:api-key}}"}',
    });
    expect(res).toEqual({ status: 200, body: 'ok' });
    expect(seen[0]).toEqual({ headers: { Authorization: 'Bearer sk_live_123' }, body: '{"k":"sk_live_123"}' });
    await expect(
      safePluginFetch('https://example.com/pay', allow, opts, { method: 'POST', headers: { A: '{{secret:missing}}' } })
    ).rejects.toThrow('not set');
    await expect(
      safePluginFetch('https://example.com/pay', allow, { ...opts, resolveSecret: undefined }, { method: 'POST', body: '{{secret:x}}' })
    ).rejects.toThrow('not available');
  });
});
