import { describe, expect, it } from 'vitest';
import { themeBuildEnv } from '../../src/server/services/themes/astro-theme-builder.js';

// U83 PLUGIN-003: the theme build process gets only what a build needs, not the site's secrets.
describe('themeBuildEnv', () => {
  const source = {
    PATH: '/usr/bin',
    HOME: '/home/mayo',
    NODE_ENV: 'production',
    ASTRO_TELEMETRY_DISABLED: '1',
    SESSION_SECRET: 'secret',
    DATABASE_URL: 'mysql://user:pass@host/db',
    SMTP_PASSWORD: 'x',
    MAYO_SETUP_CODE: 'abc',
  } as NodeJS.ProcessEnv;

  it('keeps the variables a build needs', () => {
    const env = themeBuildEnv(source);
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/mayo');
    expect(env.NODE_ENV).toBe('production');
    expect(env.ASTRO_TELEMETRY_DISABLED).toBe('1');
  });

  it('drops secrets and site settings', () => {
    const env = themeBuildEnv(source);
    expect(env.SESSION_SECRET).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.SMTP_PASSWORD).toBeUndefined();
    expect(env.MAYO_SETUP_CODE).toBeUndefined();
  });
});
