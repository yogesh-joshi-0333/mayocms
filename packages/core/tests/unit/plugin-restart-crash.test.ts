import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activatePluginInWorkerSandbox } from '../../src/server/services/shared/security-scanner.js';

// Scan C10: a plugin whose process dies while it is being restarted (before it says "ready") must
// count as a crash, so it is restarted again or deactivated, not left off while it shows as active.
const GOOD = `module.exports = { register(ctx) {} };`;
// Runs out of its 64 MB heap while loading: the process dies before it can report anything.
const DIES_ON_START = `const a = []; for (;;) a.push(new Array(1e6).fill(1));\nmodule.exports = { register() {} };`;

describe('plugin restart crash supervision', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('auto-deactivates a plugin that keeps dying during restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-restart-'));
    dirs.push(dir);
    const entry = join(dir, 'index.cjs');
    writeFileSync(entry, GOOD);
    const crashes: string[] = [];
    let deactivated: string | null = null;
    const handle = await activatePluginInWorkerSandbox(
      entry,
      'restart-crash',
      { on: () => undefined } as never,
      { on: () => undefined } as never,
      undefined,
      {
        pluginDir: dir,
        crashBackoffMs: [20, 20, 20],
        onFailure: (_slug, kind) => crashes.push(kind),
        onCrashAutoDeactivate: (slug) => { deactivated = slug; },
      }
    );
    try {
      // From now on every start dies; then the running process crashes.
      writeFileSync(entry, DIES_ON_START);
      process.kill(handle.getPid()!, 'SIGKILL');
      const until = Date.now() + 15_000;
      while (deactivated === null && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
      expect(deactivated).toBe('restart-crash');
      expect(crashes.filter((k) => k === 'crash').length).toBeGreaterThanOrEqual(3);
    } finally {
      await handle.terminate();
    }
  }, 30_000);
});
