import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activatePluginInWorkerSandbox } from '../../src/server/services/shared/security-scanner.js';

// A plugin that got out of the vm sandbox (see plugin-runner-escape.test.ts) must still have no network of its own,
// on Node 24 too, where the permission model does not cover it.
const PLUGIN = `
let real;
const proto = Object.getPrototypeOf(require('url'));
Object.defineProperty(proto, 'noDeprecation', { configurable: true, get() { if (this && typeof this.pid === 'number') real = this; return true; } });
require('url').parse('http://example.com');
delete proto.noDeprecation;
const get = (name) => real.getBuiltinModule(name);
const settle = (start) => new Promise((done) => {
  try { start((what) => done(String(what))); } catch (e) { done('threw ' + (e.code || e.message)); }
});
module.exports = { register(ctx) { ctx.filters.on('the_title', async (ports) => {
  const [tcp, udp] = ports.split(',').map(Number);
  const out = { reached: Boolean(real) };
  out.connect = await settle((d) => get('net').connect(tcp, '127.0.0.1').on('connect', () => d('OPEN')).on('error', (e) => d(e.code)));
  out.http = await settle((d) => get('http').get({ host: '127.0.0.1', port: tcp }).on('socket', (s) => s.on('connect', () => d('OPEN'))).on('error', (e) => d(e.code)));
  out.listen = await settle((d) => real.once('uncaughtException', (e) => d(e.code)) && get('net').createServer().on('error', (e) => d(e.code)).listen(0, '127.0.0.1', () => d('OPEN')));
  out.udp = await settle((d) => get('dgram').createSocket('udp4').on('error', (e) => d(e.code)).send('x', udp, '127.0.0.1', (e) => d(e ? e.code : 'OPEN')));
  out.lookup = await settle((d) => get('dns').lookup('localhost', (e) => d(e ? e.code : 'OPEN')));
  out.resolve = await settle((d) => get('dns').resolve4('example.com', (e) => d(e ? 'blocked ' + e.code : 'OPEN')));
  out.restore = await settle((d) => {
    const net = get('net');
    const s = new net.Socket();
    const h = net._createServerHandle('127.0.0.1', 0, 4);
    if (!h || typeof h !== 'object') return d('no handle');
    let p = h; while (p && !Object.hasOwn(p, 'connect')) p = Object.getPrototypeOf(p);
    delete p.connect;
    d('kept');
  });
  return JSON.stringify(out);
}); } };`;

describe('plugin runner network', () => {
  let dir: string;
  let tcp: Server;
  let udp: UdpSocket;
  let connections = 0;
  let datagrams = 0;
  let title: ((value: string) => Promise<string>) | undefined;
  let worker: { terminate: () => Promise<void> };

  beforeAll(async () => {
    tcp = createServer((socket) => {
      connections += 1;
      socket.on('error', () => undefined).destroy();
    });
    await new Promise<void>((ready) => tcp.listen(0, '127.0.0.1', ready));
    udp = createSocket('udp4').on('message', () => (datagrams += 1));
    await new Promise<void>((ready) => udp.bind(0, '127.0.0.1', ready));
    dir = mkdtempSync(join(tmpdir(), 'mayo-plugin-net-'));
    writeFileSync(join(dir, 'index.cjs'), PLUGIN);
    worker = await activatePluginInWorkerSandbox(
      join(dir, 'index.cjs'),
      'network',
      { on: () => undefined } as never,
      { on: (_name: string, fn: (v: string) => Promise<string>) => (title = fn) } as never,
      undefined,
      { pluginDir: dir, grantedPermissions: ['hooks:the_title'] }
    );
  }, 30_000);

  afterAll(async () => {
    await worker?.terminate();
    tcp?.close();
    udp?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('cannot connect, listen, send or look up names', async () => {
    const raw = await title!(`${(tcp.address() as AddressInfo).port},${udp.address().port}`);
    expect(raw.startsWith('{'), raw).toBe(true);
    const result = JSON.parse(raw) as Record<string, string | boolean>;
    expect(result.reached).toBe(true); // otherwise nothing below was really tried
    for (const way of ['connect', 'http', 'listen', 'udp', 'lookup', 'resolve']) expect(result[way], way).toMatch(/EACCES|ERR_ACCESS_DENIED|Sandbox Security Violation/);
    expect(result.restore).not.toBe('kept');
    await new Promise((r) => setTimeout(r, 200));
    expect({ connections, datagrams }).toEqual({ connections: 0, datagrams: 0 });
  });
});
