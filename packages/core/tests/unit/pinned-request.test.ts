import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pinnedRequest, resolvePublicAddress } from '../../src/server/services/plugins/plugin-http.js';

// DNS-rebinding protection shared by plugin fetches and webhooks: the request goes to the address
// that was checked, never to a second DNS answer, and it has an overall deadline.

describe('pinnedRequest', () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  const listen = async (handler: http.RequestListener) => {
    server = http.createServer(handler);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return (server.address() as AddressInfo).port;
  };

  it('connects to the pinned address even though the URL host name does not resolve, and sends the POST', async () => {
    let seen: { method?: string; host?: string; type?: string; body: string } = { body: '' };
    const port = await listen((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen = { method: req.method, host: req.headers.host, type: String(req.headers['content-type']), body };
        res.statusCode = 202;
        res.end('ok');
      });
    });
    // "rebind.invalid" never resolves: if the request looked the name up itself it would fail.
    const res = await pinnedRequest(new URL(`http://rebind.invalid:${port}/hook?x=1`), { address: '127.0.0.1', family: 4 }, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"a":1}',
    });
    expect(res.status).toBe(202);
    expect(res.body).toBe('ok');
    expect(seen).toEqual({ method: 'POST', host: `rebind.invalid:${port}`, type: 'application/json', body: '{"a":1}' });
  });

  it('stops waiting after the overall deadline, also when the server sends bytes slowly', async () => {
    const port = await listen((_req, res) => {
      res.write('x');
      const t = setInterval(() => res.write('x'), 20);
      res.on('close', () => clearInterval(t));
    });
    const started = Date.now();
    await expect(
      pinnedRequest(new URL(`http://slow.invalid:${port}/`), { address: '127.0.0.1', family: 4 }, { timeoutMs: 5_000, deadlineMs: 250 })
    ).rejects.toThrow(/overall limit/);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('refuses a response larger than the cap', async () => {
    const port = await listen((_req, res) => res.end('y'.repeat(5_000)));
    await expect(
      pinnedRequest(new URL(`http://big.invalid:${port}/`), { address: '127.0.0.1', family: 4 }, { maxBytes: 1_000 })
    ).rejects.toThrow(/maximum size/);
  });
});

describe('resolvePublicAddress', () => {
  it('returns one checked address and refuses private answers or non-IP records', async () => {
    await expect(resolvePublicAddress('shop.example', async () => [{ address: '93.184.216.34', family: 4 }])).resolves.toEqual({ address: '93.184.216.34', family: 4 });
    await expect(resolvePublicAddress('rebind.example', async () => [{ address: '93.184.216.34' }, { address: '127.0.0.1' }])).rejects.toThrow(/SSRF blocked/);
    await expect(resolvePublicAddress('odd.example', async () => [{ address: 'not-an-ip' }])).rejects.toThrow(/SSRF blocked/);
    await expect(resolvePublicAddress('10.0.0.5')).rejects.toThrow(/SSRF blocked/);
  });
});
