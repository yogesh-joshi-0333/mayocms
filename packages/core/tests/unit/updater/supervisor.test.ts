import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSupervisor as realRunSupervisor, type SupervisorOptions } from '../../../src/server/services/system/updater/supervisor.js';

const running: Array<ReturnType<typeof realRunSupervisor>> = [];
const runSupervisor = (o: SupervisorOptions) => {
  const s = realRunSupervisor(o);
  running.push(s);
  return s;
};
let dir: string;
let cli: string;
let log: string;
const setRolledBack = () => {
  const f = join(dir, 'data', 'updates', 'state.json');
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), status: 'rolled-back' }));
};
const spawns = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
const state = (patch: object) => {
  mkdirSync(join(dir, 'data', 'updates'), { recursive: true });
  writeFileSync(join(dir, 'data', 'updates', 'state.json'), JSON.stringify({ history: [], ...patch }));
};
const readState = () => JSON.parse(readFileSync(join(dir, 'data', 'updates', 'state.json'), 'utf8'));

/** A stand-in for `mayo start`. The next behaviours are read from `modes.txt`, one line per start. */
function makeCli(modes: string[]) {
  writeFileSync(join(dir, 'modes.txt'), modes.join('\n'));
  writeFileSync(
    cli,
    `const fs = require('node:fs'); const path = require('node:path');
const dir = ${JSON.stringify(dir)};
const modes = fs.readFileSync(path.join(dir, 'modes.txt'), 'utf8').split('\\n');
const n = fs.readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').filter(Boolean).length;
const mode = modes[Math.min(n, modes.length) - 1] || modes[modes.length - 1];
fs.writeFileSync(path.join(dir, 'ready-' + n), '1');
const leave = (code) => process.exit(code);
process.on('message', (m) => { if (m && m.type === 'shutdown') leave(0); });
if (mode === 'exit0') leave(0);
if (mode === 'exit75') leave(75);
if (mode === 'crash') leave(1);
if (mode === 'serve') setInterval(() => {}, 1000);
if (mode === 'hang') { process.removeAllListeners('message'); process.on('message', () => {}); setInterval(() => {}, 1000); }
if (mode === 'healthy-then-exit') {
  const f = path.join(dir, 'data', 'updates', 'state.json'); const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.writeFileSync(f, JSON.stringify({ ...s, status: 'healthy' })); setTimeout(() => leave(0), 300);
}
`,
  );
}

/** Waits until the nth fake server has really started (node start-up is slow on a busy machine). */
const started = async (n: number) => {
  for (let i = 0; i < 400 && !existsSync(join(dir, `ready-${n}`)); i++) await new Promise((r) => setTimeout(r, 25));
  expect(existsSync(join(dir, `ready-${n}`))).toBe(true);
};

const base = () => ({
  siteDir: dir,
  cliPath: cli,
  childArgs: ['start'],
  pollMs: 25,
  restartDelayMs: 5,
  stopGraceMs: 400,
  logSpawn: (n: number) => appendFileSync(log, `spawn ${n}\n`),
  log: () => undefined,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mayo-supervisor-'));
  cli = join(dir, 'fake-cli.cjs');
  log = join(dir, 'spawns.log');
  writeFileSync(log, '');
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop().then(() => s.done).catch(() => undefined)));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('supervisor', () => {
  it('lets a clean exit end the run', async () => {
    makeCli(['exit0']);
    const rollbacks: unknown[] = [];
    const sup = runSupervisor({ ...base(), rollback: async (s) => void rollbacks.push(s) });
    expect(await sup.done).toBe(0);
    expect(spawns()).toHaveLength(1);
    expect(rollbacks).toHaveLength(0);
  });

  it('restarts on exit code 75 (restart requested)', async () => {
    makeCli(['exit75', 'exit0']);
    expect(await runSupervisor({ ...base(), rollback: async () => undefined }).done).toBe(0);
    expect(spawns()).toHaveLength(2);
  });

  it('restarts a crashed server with a short delay, and gives up on a crash loop', async () => {
    makeCli(['crash', 'exit0']);
    expect(await runSupervisor({ ...base(), rollback: async () => undefined }).done).toBe(0);
    expect(spawns()).toHaveLength(2);

    writeFileSync(log, '');
    makeCli(['crash']);
    const code = await runSupervisor({ ...base(), maxCrashes: 3, crashWindowMs: 60_000, rollback: async () => undefined }).done;
    expect(code).toBe(1);
    expect(spawns()).toHaveLength(3);
  });

  it('rolls back and restarts when the new version crashes before it is healthy', async () => {
    state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: '1.0.0-1000000000', deadline: Date.now() + 60_000, migrations: false });
    makeCli(['crash', 'exit0']);
    const rolled: Array<{ snapshotId?: string; migrations?: boolean }> = [];
    const sup = runSupervisor({ ...base(), rollback: async (s) => { rolled.push({ snapshotId: s.snapshotId, migrations: s.migrations }); setRolledBack(); } });
    expect(await sup.done).toBe(0);
    expect(rolled).toEqual([{ snapshotId: '1.0.0-1000000000', migrations: false }]);
    expect(spawns()).toHaveLength(2);
  });

  it('kills a new version that never becomes healthy at the deadline, then rolls back', async () => {
    state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: '1.0.0-1000000000', deadline: Date.now() + 400, migrations: true });
    makeCli(['hang', 'exit0']);
    const rolled: unknown[] = [];
    expect(await runSupervisor({ ...base(), rollback: async (s) => { rolled.push(s.migrations); setRolledBack(); } }).done).toBe(0);
    expect(rolled).toEqual([true]);
    expect(spawns()).toHaveLength(2);
  });

  it('does not roll back an update that confirmed itself', async () => {
    state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: '1.0.0-1000000000', deadline: Date.now() + 5000 });
    makeCli(['healthy-then-exit']);
    const rolled: unknown[] = [];
    expect(await runSupervisor({ ...base(), rollback: async (s) => void rolled.push(s) }).done).toBe(0);
    expect(rolled).toHaveLength(0);
    expect(readState().status).toBe('healthy');
  });

  it('rolls back at start when a previous run died after the deadline without confirming', async () => {
    state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: '1.0.0-1000000000', deadline: Date.now() - 10_000 });
    makeCli(['exit0']);
    const rolled: unknown[] = [];
    expect(await runSupervisor({ ...base(), rollback: async (s) => { rolled.push(s); setRolledBack(); } }).done).toBe(0);
    expect(rolled).toHaveLength(1);
    expect(spawns()).toHaveLength(1);
  });

  it('restarts gracefully when an update lands while the server runs (CLI or admin update)', async () => {
    state({ status: 'idle' });
    makeCli(['serve', 'exit0']);
    const sup = runSupervisor({ ...base(), rollback: async () => undefined });
    await started(1);
    state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: '1.0.0-1000000000', deadline: Date.now() + 60_000 });
    expect(await sup.done).toBe(0);
    expect(spawns()).toHaveLength(2);
  });

  it('stops the server and ends when asked to stop', async () => {
    makeCli(['serve']);
    const sup = runSupervisor({ ...base(), rollback: async () => undefined });
    await started(1);
    await sup.stop();
    expect(await sup.done).toBe(0);
    expect(spawns()).toHaveLength(1);
  });

  it('force-stops a server that ignores the shutdown message', async () => {
    makeCli(['hang']);
    const sup = runSupervisor({ ...base(), rollback: async () => undefined });
    await started(1);
    await sup.stop();
    await sup.done;
    expect(spawns()).toHaveLength(1);
  });

  it('never rolls back in a loop when the rollback leaves the update pending', async () => {
    state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: 'x', deadline: Date.now() - 1 });
    makeCli(['exit0']);
    let calls = 0;
    expect(await runSupervisor({ ...base(), rollback: async () => void calls++ }).done).toBe(0);
    expect(calls).toBe(1);
    expect(readState().status).toBe('failed');
  });

  it('survives a failing rollback (reports it and keeps the site up rather than looping)', async () => {
    state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: 'x', deadline: Date.now() - 1 });
    makeCli(['exit0']);
    const logs: string[] = [];
    const sup = runSupervisor({ ...base(), log: (m) => logs.push(m), rollback: async () => { throw new Error('disk gone'); } });
    expect(await sup.done).toBe(0);
    expect(logs.join('\n')).toMatch(/rollback failed/i);
  });
});

describe('supervisor actions requested from the admin screen', () => {
  it('stops the server, runs the update with it stopped, then starts the new version', async () => {
    state({ status: 'idle' });
    makeCli(['serve', 'exit0']);
    const events: string[] = [];
    const sup = runSupervisor({
      ...base(),
      rollback: async () => undefined,
      performUpdate: async (s) => {
        events.push(`update ${s.requested?.kind === 'update' ? s.requested.version : '?'} (server running: ${spawns().length === 1 && !existsSync(join(dir, 'ready-2'))})`);
        state({ status: 'pending-health', from: '1.0.0', to: '2.0.0', snapshotId: '1.0.0-1000000000', deadline: Date.now() + 60_000 });
      },
    });
    await started(1);
    state({ status: 'update-requested', requested: { kind: 'update', version: '2.0.0' } });
    expect(await sup.done).toBe(0);
    expect(events).toEqual(['update 2.0.0 (server running: true)']);
    expect(spawns()).toHaveLength(2);
  });

  it('runs a requested rollback with the server stopped and restarts', async () => {
    state({ status: 'idle' });
    makeCli(['serve', 'exit0']);
    const seen: unknown[] = [];
    const sup = runSupervisor({
      ...base(),
      rollback: async () => undefined,
      performRollback: async (s) => {
        seen.push(s.requested);
        state({ status: 'rolled-back', to: '1.0.0' });
      },
    });
    await started(1);
    state({ status: 'rollback-requested', requested: { kind: 'rollback', snapshotId: '1.0.0-1000000000', restoreDatabase: true } });
    expect(await sup.done).toBe(0);
    expect(seen).toEqual([{ kind: 'rollback', snapshotId: '1.0.0-1000000000', restoreDatabase: true }]);
  });

  it('handles a request found at start (the supervisor was down when it was made)', async () => {
    state({ status: 'update-requested', requested: { kind: 'update', version: '2.0.0' } });
    makeCli(['exit0']);
    let ran = 0;
    expect(await runSupervisor({ ...base(), rollback: async () => undefined, performUpdate: async () => { ran++; state({ status: 'idle' }); } }).done).toBe(0);
    expect(ran).toBe(1);
    expect(spawns()).toHaveLength(1);
  });

  it('a failing action clears the request with its reason, so it never repeats', async () => {
    state({ status: 'update-requested', requested: { kind: 'update', version: '2.0.0' } });
    makeCli(['exit0']);
    let ran = 0;
    const sup = runSupervisor({ ...base(), rollback: async () => undefined, performUpdate: async () => { ran++; throw new Error('The database backup failed.'); } });
    expect(await sup.done).toBe(0);
    expect(ran).toBe(1);
    expect(readState()).toMatchObject({ status: 'idle', message: 'The database backup failed.' });
  });
});
