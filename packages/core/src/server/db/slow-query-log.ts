/**
 * @module db/slow-query-log.ts
 * @description Optional slow query log. `DATABASE_LOG_SLOW_MS=200` logs each PostgreSQL or MySQL query that takes
 * 200 ms or longer. A line holds the time and the SQL shape only: literal values are removed and bound values
 * (the second argument) are never read, so no password, e-mail address or token reaches the log. 0 (default) = off.
 * The threshold is a server setting (Admin → Settings → Database): the pool wrappers take a
 * getter and read it per query, so a saved value applies at once, including turning it on.
 */

export interface SlowQueryEntry {
  ms: number;
  shape: string;
}

export function readSlowQueryMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.DATABASE_LOG_SLOW_MS?.trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 3_600_000) {
    throw new Error('DATABASE_LOG_SLOW_MS must be a whole number from 0 to 3600000.');
  }
  return n;
}

/** The SQL without literal values: strings and numbers become `?`; `$1` and `?` placeholders stay. */
export function queryShape(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, '?')
    .replace(/(?<![\w$.])\d+(?:\.\d+)?(?![\w$])/g, '?')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

type QueryFn = (...args: any[]) => unknown;

function textOf(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg && typeof arg === 'object') {
    const o = arg as { text?: unknown; sql?: unknown };
    if (typeof o.text === 'string') return o.text;
    if (typeof o.sql === 'string') return o.sql;
  }
  return '';
}

/**
 * Wraps `query` (and `execute`, when it exists) of a pool so a slow call is reported.
 * `limitMs` may be a getter, read per query, so the setting can change (or turn on)
 * without a restart; a limit of 0 reports nothing. The wrapped call returns exactly
 * what the original returns.
 */
export function instrumentSlowQueries(
  pool: object,
  limitMs: number | (() => number),
  log: (entry: SlowQueryEntry) => void
): void {
  const limit = () => (typeof limitMs === 'function' ? limitMs() : limitMs);
  if (typeof limitMs === 'number' && limitMs <= 0) return;
  const target = pool as Record<string, unknown>;
  for (const name of ['query', 'execute']) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    target[name] = function (this: unknown, ...args: unknown[]) {
      const started = Date.now();
      const done = () => {
        const ms = Date.now() - started;
        const threshold = limit();
        if (threshold > 0 && ms >= threshold) {
          try {
            log({ ms, shape: queryShape(textOf(args[0])) });
          } catch { /* a log problem never breaks a query */ }
        }
      };
      const result = (original as QueryFn).apply(pool, args);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        (result as Promise<unknown>).then(done, done);
      } else {
        done();
      }
      return result;
    };
  }
}

export function logSlowQuery(entry: SlowQueryEntry): void {
  console.warn(`[db] slow query ${entry.ms} ms: ${entry.shape}`);
}
