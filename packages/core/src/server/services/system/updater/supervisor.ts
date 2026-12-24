/**
 * @module services/system/updater/supervisor.ts
 * @description Runs the Mayo server as a child process so a site can update and recover without anyone logging in.
 * It is small and never changes during an update (it stays in memory while files are replaced), which is why it is the
 * part that can always bring the site back:
 *  - restarts the server after an update (exit code 75, or a new update appearing in the update state file);
 *  - rolls back when a new version crashes, or does not report healthy before its deadline;
 *  - restarts a crashed server with a growing delay, and gives up on a crash loop so the process manager can decide;
 *  - forwards a stop request to the server through IPC (works on Windows, where signals do not) and force-kills after a grace period.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { clearRequest, markUpdateFailed, readUpdateState, recoverInterruptedUpdate, type UpdateState } from './updater.js';

export interface SupervisorOptions {
  siteDir: string;
  /** The Mayo CLI entry (cli.js) the child runs, resolved again for every start so an update takes effect. */
  cliPath: string;
  childArgs: string[];
  env?: NodeJS.ProcessEnv;
  /** Puts the previous version back. Called with the state of the update that failed. */
  rollback: (state: UpdateState) => Promise<void>;
  /** Carry out an update requested from the admin screen. Runs with the server stopped; it writes the update state itself. */
  performUpdate?: (state: UpdateState) => Promise<void>;
  /** Carry out a rollback requested from the admin screen, with the server stopped. */
  performRollback?: (state: UpdateState) => Promise<void>;
  pollMs?: number;
  restartDelayMs?: number;
  stopGraceMs?: number;
  maxCrashes?: number;
  crashWindowMs?: number;
  log?: (message: string) => void;
  /** Test hook: called with the start number just before each start. */
  logSpawn?: (n: number) => void;
}

type Outcome =
  | { kind: 'exit'; code: number | null }
  | { kind: 'restart-requested' }
  | { kind: 'deadline' }
  | { kind: 'action-requested' }
  | { kind: 'stopped'; code: number | null };

const isRequest = (status: string) => status === 'update-requested' || status === 'rollback-requested';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function runSupervisor(options: SupervisorOptions): { done: Promise<number>; stop: () => Promise<void> } {
  const pollMs = options.pollMs ?? 1000;
  const baseDelay = options.restartDelayMs ?? 1000;
  const grace = options.stopGraceMs ?? 15_000;
  const maxCrashes = options.maxCrashes ?? 5;
  const crashWindow = options.crashWindowMs ?? 60_000;
  const log = options.log ?? ((m: string) => process.stdout.write(`[mayo] ${m}\n`));

  let stopping = false;
  let current: { child: ChildProcess; exited: Promise<number | null> } | null = null;
  let starts = 0;
  const asked = new WeakSet<ChildProcess>();

  function start(): NonNullable<typeof current> {
    options.logSpawn?.(++starts);
    const child = spawn(process.execPath, [options.cliPath, ...options.childArgs], {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, ...options.env, MAYO_SUPERVISED: '1' },
    });
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      // 'error' also fires for failed IPC sends; only a server that could not be started at all counts as a failure.
      child.once('error', () => {
        if (child.pid === undefined) resolve(1);
      });
    });
    return { child, exited };
  }

  /** Asks the server to finish; after the grace period it is killed. Resolves once it is gone. */
  async function shutdownChild(run: NonNullable<typeof current>): Promise<number | null> {
    if (!asked.has(run.child) && run.child.exitCode === null && run.child.signalCode === null) {
      asked.add(run.child); // one request per server: a second one only races with its exit
      try {
        run.child.send({ type: 'shutdown' }, () => undefined);
      } catch {
        // the channel is already closed
      }
    }
    const result = await Promise.race([run.exited, sleep(grace).then(() => 'timeout' as const)]);
    if (result === 'timeout') {
      run.child.kill('SIGKILL');
      return run.exited;
    }
    return result;
  }

  async function watch(run: NonNullable<typeof current>, startedWith: UpdateState): Promise<Outcome> {
    let exitCode: number | null | undefined;
    void run.exited.then((c) => (exitCode = c));
    for (;;) {
      await Promise.race([run.exited, sleep(pollMs)]);
      if (exitCode !== undefined) return { kind: 'exit', code: exitCode };
      if (stopping) return { kind: 'stopped', code: await shutdownChild(run) };
      const state = readUpdateState(options.siteDir);
      if (isRequest(state.status)) return { kind: 'action-requested' };
      if (startedWith.status !== 'pending-health' && state.status === 'pending-health') return { kind: 'restart-requested' };
      if (startedWith.status === 'pending-health' && state.status === 'pending-health' && state.deadline !== undefined && Date.now() > state.deadline) {
        return { kind: 'deadline' };
      }
    }
  }

  async function rollBack(state: UpdateState, why: string): Promise<void> {
    log(`${why}. Rolling back to ${state.from ?? 'the previous version'}.`);
    try {
      await options.rollback(state);
      // A rollback that leaves the update pending would be repeated forever: never allow that.
      if (readUpdateState(options.siteDir).status === 'pending-health') markUpdateFailed(options.siteDir, 'the rollback did not complete');
      else log(`Rolled back to ${state.from ?? 'the previous version'}.`);
    } catch (err) {
      log(`Rollback failed: ${(err as Error).message}. The site will keep trying to run the current files.`);
      markUpdateFailed(options.siteDir, 'automatic rollback failed');
    }
  }

  /** Runs a requested update or rollback (the server is stopped). Whatever happens, the request is gone afterwards. */
  async function runAction(state: UpdateState): Promise<void> {
    const kind = state.requested?.kind;
    log(kind === 'rollback' ? 'Going back to an earlier version as requested.' : 'Updating as requested.');
    try {
      const action = kind === 'rollback' ? options.performRollback : options.performUpdate;
      if (!action) throw new Error('This site cannot do that from the admin.');
      await action(state);
    } catch (err) {
      log(`The request failed: ${(err as Error).message}`);
      if (isRequest(readUpdateState(options.siteDir).status)) clearRequest(options.siteDir, (err as Error).message);
    }
    if (isRequest(readUpdateState(options.siteDir).status)) clearRequest(options.siteDir, 'The request did not finish.');
  }

  async function loop(): Promise<number> {
    const crashes: number[] = [];
    for (;;) {
      try {
        // An update or rollback cut off by a power cut or kill must not block every later one (scan C2).
        if (recoverInterruptedUpdate(options.siteDir)) log(readUpdateState(options.siteDir).message ?? 'An interrupted update was cleaned up.');
      } catch (err) {
        log(`Could not clean up an interrupted update: ${(err as Error).message}`);
      }
      let state = readUpdateState(options.siteDir);
      if (isRequest(state.status)) {
        await runAction(state);
        state = readUpdateState(options.siteDir);
      }
      if (state.status === 'pending-health' && state.deadline !== undefined && Date.now() > state.deadline) {
        await rollBack(state, 'A previous update never confirmed it was healthy');
        state = readUpdateState(options.siteDir);
      }
      current = start();
      const outcome = await watch(current, state);
      const run = current;

      if (outcome.kind === 'stopped') return outcome.code ?? 0;
      if (outcome.kind === 'restart-requested') {
        log('An update was installed. Restarting to finish it.');
        await shutdownChild(run);
        continue;
      }
      if (outcome.kind === 'action-requested') {
        await shutdownChild(run);
        continue; // the loop start runs the request
      }
      if (outcome.kind === 'deadline') {
        await shutdownChild(run);
        await rollBack(readUpdateState(options.siteDir), 'The new version did not report healthy in time');
        continue;
      }
      // the server exited by itself
      const code = outcome.code;
      if (stopping) return code ?? 0;
      if (code === 75) continue;
      const after = readUpdateState(options.siteDir);
      if (code === 0 || code === null) {
        if (code === 0) return 0;
      }
      if (state.status === 'pending-health' && after.status === 'pending-health') {
        await rollBack(after, `The new version stopped before it was healthy (exit ${code})`);
        continue;
      }
      const now = Date.now();
      crashes.push(now);
      while (crashes.length && now - crashes[0]! > crashWindow) crashes.shift();
      if (crashes.length >= maxCrashes) {
        log(`The server stopped ${crashes.length} times within ${Math.round(crashWindow / 1000)} s (last exit ${code}). Giving up.`);
        return code ?? 1;
      }
      const delay = Math.min(baseDelay * 2 ** (crashes.length - 1), 30_000);
      log(`The server stopped (exit ${code}). Restarting in ${Math.round(delay / 100) / 10} s.`);
      await sleep(delay);
      if (stopping) return 0;
    }
  }

  const done = loop();
  return {
    done,
    stop: async () => {
      stopping = true;
      if (current) await shutdownChild(current);
    },
  };
}
