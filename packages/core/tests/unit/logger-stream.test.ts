import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { createLogger } from '../../src/server/logger.js';

const streamOf = (logger: unknown) => (logger as Record<symbol, unknown>)[pino.symbols.streamSym];

describe('createLogger', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('development loggers share one in-process stream instead of a thread each', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const first = streamOf(createLogger());
    expect(streamOf(createLogger())).toBe(first);
    expect((first as { worker?: unknown }).worker).toBeUndefined();
  });

  it('production writes plain JSON lines, not the readable form', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const readable = streamOf(createLogger());
    vi.stubEnv('NODE_ENV', 'production');
    expect(streamOf(createLogger())).not.toBe(readable);
  });
});
