import { describe, expect, it } from 'vitest';
import { getHostingChecks } from '../../src/server/services/system/hosting.js';

const base = {
  SITE_URL: 'https://example.com',
  NODE_ENV: 'production',
  MAYO_SECRET_KEY: 'x'.repeat(40),
};
const get = (env: Record<string, string>, name: string) =>
  getHostingChecks({ ...base, ...env }).find((c) => c.name === name)!;

describe('hosting checks judge the same trimmed values the server uses (tasks 14-16)', () => {
  it('a database address with stray spaces is not a failure', () => {
    const c = get({ DATABASE_URL: '  postgres://host/db  ' }, 'database');
    expect(c.status).toBe('ok');
  });

  it('the example sender address is caught even with stray spaces or capitals', () => {
    const c = get({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: '  NoReply@YourDomain.com ' }, 'email');
    expect(c.status).toBe('fail');
    expect(c.setting).toBe('SMTP_FROM');
  });

  it('a backup bucket equal to the media bucket is caught despite stray spaces', () => {
    const c = get(
      {
        STORAGE_PROVIDER: 's3',
        S3_ENDPOINT: 'https://s3.example.com',
        S3_BUCKET: 'media',
        S3_ACCESS_KEY_ID: 'id',
        S3_SECRET_ACCESS_KEY: 'secret',
        BACKUP_S3_BUCKET: ' media ',
      },
      'backup storage'
    );
    expect(c.status).toBe('fail');
    expect(JSON.stringify(c)).not.toContain('secret');
  });
});
