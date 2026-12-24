import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getMayoVersion } from '../../../src/server/config/version.js';
import { confirmUpdateHealthy, healthProbeUrl } from '../../../src/server/services/system/updater/health.js';
import { readUpdateState } from '../../../src/server/services/system/updater/updater.js';

let site: string;
const logs: string[] = [];
const logger = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(`warn:${m}`) };
const setState = (state: object) => {
  mkdirSync(join(site, 'data', 'updates'), { recursive: true });
  writeFileSync(join(site, 'data', 'updates', 'state.json'), JSON.stringify({ history: [], ...state }));
};

beforeEach(() => {
  site = mkdtempSync(join(tmpdir(), 'mayo-health-'));
  logs.length = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('confirmUpdateHealthy', () => {
  it('confirms a pending update after a good health answer', async () => {
    setState({ status: 'pending-health', from: '0.0.1', to: getMayoVersion() });
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    confirmUpdateHealthy(site, 5000, logger, fetchFn);
    await vi.advanceTimersByTimeAsync(2000);
    expect(readUpdateState(site).status).toBe('healthy');
    expect(logs[0]).toContain('confirmed healthy');
  });

  it('does not confirm while the health answer is bad, and warns at the end', async () => {
    setState({ status: 'pending-health', from: '0.0.1', to: getMayoVersion() });
    const fetchFn = vi.fn(async () => new Response('down', { status: 503 })) as unknown as typeof fetch;
    confirmUpdateHealthy(site, 5000, logger, fetchFn);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(readUpdateState(site).status).toBe('pending-health');
    expect(logs.some((l) => l.startsWith('warn:'))).toBe(true);
  });

  it('does nothing when no update is waiting, or it is for another version', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    confirmUpdateHealthy(site, 5000, logger, fetchFn);
    setState({ status: 'pending-health', from: '0.0.1', to: '99.0.0' });
    confirmUpdateHealthy(site, 5000, logger, fetchFn);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('asks the address the server is bound to (HOST=10.0.0.5), so a good update is not rolled back (scan C4)', async () => {
    setState({ status: 'pending-health', from: '0.0.1', to: getMayoVersion() });
    const urls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      urls.push(url);
      return url.startsWith('http://10.0.0.5:5000/') ? new Response('{}', { status: 200 }) : Promise.reject(new Error('ECONNREFUSED'));
    }) as unknown as typeof fetch;
    confirmUpdateHealthy(site, 5000, logger, fetchFn, '10.0.0.5');
    await vi.advanceTimersByTimeAsync(2000);
    expect(urls[0]).toBe('http://10.0.0.5:5000/api/v1/health');
    expect(readUpdateState(site).status).toBe('healthy');
  });
});

describe('healthProbeUrl', () => {
  it('uses loopback for a wildcard or missing host and the bound address otherwise', () => {
    expect(healthProbeUrl(undefined, 4321)).toBe('http://127.0.0.1:4321/api/v1/health');
    expect(healthProbeUrl('', 4321)).toBe('http://127.0.0.1:4321/api/v1/health');
    expect(healthProbeUrl('0.0.0.0', 4321)).toBe('http://127.0.0.1:4321/api/v1/health');
    expect(healthProbeUrl('::', 4321)).toBe('http://[::1]:4321/api/v1/health');
    expect(healthProbeUrl('[::]', 4321)).toBe('http://[::1]:4321/api/v1/health');
    expect(healthProbeUrl('localhost', 4321)).toBe('http://localhost:4321/api/v1/health');
    expect(healthProbeUrl('10.0.0.5', 4321)).toBe('http://10.0.0.5:4321/api/v1/health');
    expect(healthProbeUrl('fd00::5', 4321)).toBe('http://[fd00::5]:4321/api/v1/health');
    expect(healthProbeUrl('[fd00::5]', 4321)).toBe('http://[fd00::5]:4321/api/v1/health');
  });
});
