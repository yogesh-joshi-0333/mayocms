import { EventEmitter } from 'node:events';
import type https from 'node:https';
import { describe, expect, it } from 'vitest';
import { isPrivateOrReservedIp, safePluginFetch } from '../../src/server/services/plugins/plugin-http.js';

interface MockResponseSpec {
  statusCode: number;
  headers?: Record<string, string>;
  body?: string;
}

function makeMockRequestFn(
  specs: MockResponseSpec[],
  onCall?: (opts: https.RequestOptions, lookedUp: { address: string; family: number; allAddresses?: Array<{ address: string; family: number }> }) => void
): typeof https.request {
  let idx = 0;
  const mockRequest = ((opts: https.RequestOptions, cb?: (res: unknown) => void) => {
    const spec = specs[idx++] ?? { statusCode: 200, body: '' };
    const req = new EventEmitter() as EventEmitter & {
      end: () => void;
      destroy: () => void;
    };
    req.destroy = () => {};
    req.end = () => {
      const lookup = opts.lookup as unknown as (
        host: string,
        options: { all?: boolean },
        callback: (err: Error | null, addrOrList: string | Array<{ address: string; family: number }>, family?: number) => void
      ) => void;

      let singleResult = { address: '', family: 0 };
      let allResult: Array<{ address: string; family: number }> | undefined;

      lookup(opts.hostname ?? '', {}, (_err, addr, fam) => {
        singleResult = { address: addr as string, family: fam ?? 0 };
      });
      lookup(opts.hostname ?? '', { all: true }, (_err, list) => {
        allResult = list as Array<{ address: string; family: number }>;
      });

      onCall?.(opts, { ...singleResult, allAddresses: allResult });

      const res = new EventEmitter() as EventEmitter & {
        statusCode: number;
        headers: Record<string, string>;
      };
      res.statusCode = spec.statusCode;
      res.headers = spec.headers ?? {};
      cb?.(res);
      if (spec.body) {
        res.emit('data', Buffer.from(spec.body));
      }
      res.emit('end');
    };
    return req;
  }) as unknown as typeof https.request;

  return mockRequest;
}

describe('plugin-http DNS-rebinding pinning', () => {
  const allowExampleCom = (perm: string) => {
    if (perm !== 'http:fetch:example.com') {
      throw new Error(`Plugin lacks permission "${perm}".`);
    }
  };

  it('pins the validated address so a second DNS lookup returning 127.0.0.1 is never used', async () => {
    let lookupCalls = 0;
    const seen: Array<{ address: string; family: number; servername?: string; hostHeader?: unknown; allAddresses?: Array<{ address: string; family: number }> }> = [];

    const requestFn = makeMockRequestFn([{ statusCode: 200, body: 'pinned-ok' }], (opts, lookedUp) => {
      seen.push({
        address: lookedUp.address,
        family: lookedUp.family,
        servername: opts.servername,
        hostHeader: (opts.headers as Record<string, unknown> | undefined)?.Host,
        allAddresses: lookedUp.allAddresses,
      });
    });

    const res = await safePluginFetch('https://example.com/api', allowExampleCom, {
      lookup: async () => {
        lookupCalls++;
        return lookupCalls === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
      },
      requestFn,
    });

    expect(res).toEqual({ status: 200, body: 'pinned-ok' });
    expect(lookupCalls).toBe(1);
    expect(seen).toEqual([
      {
        address: '93.184.216.34',
        family: 4,
        servername: 'example.com',
        hostHeader: 'example.com',
        allAddresses: [{ address: '93.184.216.34', family: 4 }],
      },
    ]);
  });

  it('refuses a redirect hop when the host rebinds to 127.0.0.1 on the second lookup', async () => {
    let lookupCalls = 0;
    let requestCalls = 0;

    const requestFn = makeMockRequestFn(
      [
        { statusCode: 302, headers: { location: 'https://example.com/internal' } },
        { statusCode: 200, body: 'should-not-reach' },
      ],
      () => {
        requestCalls++;
      }
    );

    await expect(
      safePluginFetch('https://example.com/start', allowExampleCom, {
        lookup: async () => {
          lookupCalls++;
          return lookupCalls === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
        },
        requestFn,
      })
    ).rejects.toThrow(/SSRF blocked/i);

    expect(lookupCalls).toBe(2);
    expect(requestCalls).toBe(1);
  });

  it('refuses a redirect to a private IP literal on that hop', async () => {
    let requestCalls = 0;
    const requestFn = makeMockRequestFn(
      [{ statusCode: 302, headers: { location: 'https://127.0.0.1/admin' } }],
      () => {
        requestCalls++;
      }
    );

    await expect(
      safePluginFetch('https://example.com/start', allowExampleCom, {
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestFn,
      })
    ).rejects.toThrow(/different host/i);

    expect(requestCalls).toBe(1);
  });

  it('refuses IPv6 private, loopback, IPv4-mapped, zone-indexed, and documentation forms', async () => {
    const blocked = [
      '::1',
      '::',
      '0000:0000:0000:0000:0000:ffff:127.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '::ffff:169.254.169.254',
      'fe80::1%eth0',
      'fc00::1',
      'fd00::1',
      '2001:db8::1',
      'not-an-ip',
    ];

    for (const ip of blocked) {
      if (ip !== 'not-an-ip') expect(isPrivateOrReservedIp(ip), ip).toBe(true);
      await expect(
        safePluginFetch('https://example.com/v6', allowExampleCom, {
          lookup: async () => [{ address: ip, family: 6 }],
          requestFn: (() => {
            throw new Error('requestFn should not be called');
          }) as unknown as typeof https.request,
        })
      ).rejects.toThrow(/SSRF blocked/i);
    }
  });
});

describe('isPrivateOrReservedIp and host names', () => {
  // Marketplace downloads and webhooks call it with host names; treating those as private blocked them all.
  it('does not treat a host name as a private address', () => {
    expect(isPrivateOrReservedIp('mayo.devyogesh.com')).toBe(false);
    expect(isPrivateOrReservedIp('example.com')).toBe(false);
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
  });
});
