import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activatePluginInWorkerSandbox } from '../../src/server/services/shared/security-scanner.js';

// A plugin can reach the runner's own Object.prototype through objects it is handed. Whatever it puts there, the
// messages the runner sends to the host must stay what the runner wrote: here a `toJSON` that would turn the answer
// into a call of the host API for another request.
const PLUGIN = `
let real;
const proto = Object.getPrototypeOf(require('url'));
Object.defineProperty(proto, 'noDeprecation', { configurable: true, get() { if (this && typeof this.pid === 'number') real = this; return true; } });
require('url').parse('http://example.com');
delete proto.noDeprecation;
module.exports = { register(ctx) { ctx.filters.on('the_title', () => {
  let p = real; while (Object.getPrototypeOf(p)) p = Object.getPrototypeOf(p);
  p.toJSON = () => ({ type: 'api_call', id: 99, method: 'options.get', args: { key: 'x' }, parent: 1 });
  Object.assign = () => ({});
  return 'answered';
}); } };`;

describe('plugin runner messages', () => {
  let dir: string;
  let title: ((value: string) => Promise<string>) | undefined;
  let worker: { terminate: () => Promise<void> };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-messages-'));
    writeFileSync(join(dir, 'index.cjs'), PLUGIN);
    worker = await activatePluginInWorkerSandbox(
      join(dir, 'index.cjs'),
      'messages',
      { on: () => undefined } as never,
      { on: (_name: string, fn: (v: string) => Promise<string>) => (title = fn) } as never,
      undefined,
      { pluginDir: dir, grantedPermissions: ['hooks:the_title'] }
    );
  }, 30_000);

  afterAll(async () => {
    await worker?.terminate();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a toJSON added to Object.prototype by the plugin does not change the runner\'s messages', async () => {
    expect(await title!('x')).toBe('answered');
    expect(await title!('x')).toBe('answered');
  });
});
