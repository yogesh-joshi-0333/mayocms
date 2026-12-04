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
