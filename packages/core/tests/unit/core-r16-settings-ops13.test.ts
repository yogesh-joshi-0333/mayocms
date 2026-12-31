import { afterEach, describe, expect, it } from 'vitest';
import { setSavedSettings } from '../../src/server/config/env.js';
import { createLogger } from '../../src/server/logger.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';
import { settingsCatalogue } from '../../src/server/services/system/settings-registry.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';
import type { MayoDB } from '../../src/server/db/client.js';

// Round 16 settings/ops13: log level, theme-build memory and the media
// base address as server settings (environment-only before, named as the
// R15 leftover), a saved log level that reaches loggers made earlier, and
// heap-limit / heap-available process metrics.
describe('core r16 settings/ops13 (unit)', () => {
  const before = process.env.LOG_LEVEL;
  afterEach(() => {
    setSavedSettings({});
    if (before === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = before;
  });

  it('operations group carries log level, theme-build memory and media address with today\u2019s defaults', () => {
    const ops = SERVER_SETTING_GROUPS.find((g) => g.id === 'operations')!;
    expect(ops).toBeDefined();
    expect(ops.fields.map((f) => f.key)).toEqual(
      expect.arrayContaining(['LOG_LEVEL', 'THEME_BUILD_MEMORY_MB', 'MEDIA_BASE_URL'])
    );
    const catalogue = settingsCatalogue();
    const entry = (key: string) => catalogue.find((e) => e.key === key && e.scope === 'server' && e.group === 'operations')!;
    expect(entry('LOG_LEVEL')).toMatchObject({ type: 'select', default: '', secret: false, public: false, restartRequired: false });
    expect(entry('LOG_LEVEL').options).toContain('');
    expect(entry('LOG_LEVEL').options).toContain('warn');
    expect(entry('THEME_BUILD_MEMORY_MB')).toMatchObject({ type: 'number', default: '512', secret: false, public: false });
    expect(entry('MEDIA_BASE_URL')).toMatchObject({ type: 'text', default: '', secret: false, public: false });
  });

  it('a saved log level reaches a logger made before it was saved', async () => {
    delete process.env.LOG_LEVEL;
    setSavedSettings({});
    const logger = createLogger();
    const child = logger.child({ module: 'probe' });
    const automatic = logger.level;
    expect(['debug', 'info']).toContain(automatic);

    const { applySavedLogLevel } = await import('../../src/server/logger.js');
    setSavedSettings({ LOG_LEVEL: 'error' });
    applySavedLogLevel();
    expect(logger.level).toBe('error');
    expect(child.level).toBe('error');
    // A logger made now starts at the saved level too.
    expect(createLogger().level).toBe('error');

    // Clearing the saved value returns to the automatic level.
    setSavedSettings({});
    applySavedLogLevel();
    expect(logger.level).toBe(automatic);

    // The environment still wins over a saved value.
    process.env.LOG_LEVEL = 'warn';
    setSavedSettings({ LOG_LEVEL: 'error' });
    applySavedLogLevel();
    expect(logger.level).toBe('warn');
    expect(createLogger().level).toBe('warn');

    // A corrupt saved value can never crash logging or silence it by accident.
    delete process.env.LOG_LEVEL;
    setSavedSettings({ LOG_LEVEL: 'shouty' });
    applySavedLogLevel();
    expect(logger.level).toBe(automatic);
  });

  it('metrics carry heap limit and heap available series', async () => {
    const text = await renderMetrics({} as MayoDB, '0.1.0');
    expect(text).toContain('# TYPE mayo_process_heap_limit_bytes gauge');
    expect(text).toMatch(/^mayo_process_heap_limit_bytes [1-9]\d*$/m);
    expect(text).toContain('# TYPE mayo_process_heap_available_bytes gauge');
    expect(text).toMatch(/^mayo_process_heap_available_bytes \d+$/m);
  });
});
