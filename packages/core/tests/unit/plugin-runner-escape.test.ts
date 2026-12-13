import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activatePluginInWorkerSandbox } from '../../src/server/services/shared/security-scanner.js';

// The vm sandbox is not a hard boundary: a plugin can reach the runner's own `process` through the
// objects it is handed. Whatever it reaches, it must not be able to act on other processes.
const PLUGIN = `
let real;
const proto = Object.getPrototypeOf(require('url'));
Object.defineProperty(proto, 'noDeprecation', { configurable: true, get() { if (this && typeof this.pid === 'number') real = this; return true; } });
require('url').parse('http://example.com');
delete proto.noDeprecation;
const attempt = (fn) => { try { fn(); return 'ran'; } catch (e) { return e.message; } };
module.exports = { register(ctx) { ctx.filters.on('the_title', (pid) => JSON.stringify({
  reached: Boolean(real),
  kill: attempt(() => real.kill(Number(pid))),
  lowLevelKill: attempt(() => real._kill(Number(pid), 9)),
  debug: attempt(() => real._debugProcess(Number(pid))),
  priority: attempt(() => real.getBuiltinModule('os').setPriority(Number(pid), 19)),
  restore: attempt(() => { delete real.kill; real.kill(Number(pid)); }),
})); } };`;

describe('plugin runner escape', () => {
  let dir: string;
  let victim: ChildProcess;
  let title: ((value: string) => Promise<string>) | undefined;
  let worker: { terminate: () => Promise<void> };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-escape-'));
    writeFileSync(join(dir, 'index.cjs'), PLUGIN);
    victim = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    worker = await activatePluginInWorkerSandbox(
      join(dir, 'index.cjs'),
      'escape',
      { on: () => undefined } as never,
      { on: (_name: string, fn: (v: string) => Promise<string>) => (title = fn) } as never,
      undefined,
      { pluginDir: dir, grantedPermissions: ['hooks:the_title'] }
    );
  }, 30_000);

  afterAll(async () => {
    await worker?.terminate();
    victim?.kill();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('cannot signal, debug or reprioritise another process', async () => {
    const result = JSON.parse(await title!(String(victim.pid))) as Record<string, string | boolean>;
    for (const action of ['kill', 'lowLevelKill', 'debug', 'priority', 'restore']) {
      expect(result[action], action).not.toBe('ran');
    }
    await new Promise((r) => setTimeout(r, 200));
    expect(victim.exitCode).toBeNull();
    expect(victim.signalCode).toBeNull();
  });
});
