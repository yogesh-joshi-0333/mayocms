import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
const rootScripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;

describe('one-click deploy files', () => {
  it('render.yaml builds and starts with scripts that exist, and keeps secrets out of the file', () => {
    const yaml = read('render.yaml');
    expect(yaml).toContain('buildCommand: npm ci && npm run build');
    expect(yaml).toContain('startCommand: npm start');
    expect(rootScripts.build).toBeTruthy();
    expect(rootScripts.start).toBeTruthy();
    // The database address is pasted in the dashboard; the setup code is generated there. Neither is written here.
    expect(yaml).toMatch(/key: DATABASE_URL\s+sync: false/);
    expect(yaml).toMatch(/key: MAYO_SETUP_TOKEN\s+generateValue: true/);
    expect(yaml).not.toMatch(/postgres(ql)?:\/\/|mysql:\/\//i);
  });

  it('vercel.json points at functions that exist and has no more than a daily cron (the free plan refuses more)', () => {
    const config = JSON.parse(read('vercel.json')) as {
      functions: Record<string, unknown>;
      crons: Array<{ path: string; schedule: string }>;
    };
    for (const file of Object.keys(config.functions)) expect(() => read(file)).not.toThrow();
    for (const cron of config.crons) {
      const [minute, hour, dayOfMonth] = cron.schedule.split(' ');
      expect(minute).toMatch(/^\d+$/); // one fixed minute and hour: at most once a day
      expect(hour).toMatch(/^\d+$/);
      expect(dayOfMonth).toBeDefined();
      expect(() => read(`api${cron.path.replace(/^\/api/, '')}.mjs`)).not.toThrow();
    }
  });
});
