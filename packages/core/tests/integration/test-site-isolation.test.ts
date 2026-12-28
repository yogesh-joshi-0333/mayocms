import { describe, it, expect } from 'vitest';
import { createTestSite } from '../../src/server/testing.js';

// A throw-away site (and therefore `mayo plugin:certify`, which builds one) must
// never inherit the real site's database address from the environment: certifying
// a package inside a live site folder must not touch the live database.

describe('test site isolation', () => {
  it('ignores DATABASE_URL/DATABASE_CLIENT from the environment and restores them', async () => {
    const prev = { url: process.env.DATABASE_URL, client: process.env.DATABASE_CLIENT };
    process.env.DATABASE_URL = 'postgres://nobody:secret@127.0.0.1:1/real-site';
    process.env.DATABASE_CLIENT = 'postgres';
    try {
      const site = await createTestSite();
      try {
        expect(process.env.DATABASE_URL).toBeUndefined();
        expect(process.env.DATABASE_CLIENT).toBeUndefined();
        expect((await site.get('/')).status).toBe(200);
      } finally {
        await site.close();
      }
      expect(process.env.DATABASE_URL).toBe('postgres://nobody:secret@127.0.0.1:1/real-site');
      expect(process.env.DATABASE_CLIENT).toBe('postgres');
    } finally {
      if (prev.url === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prev.url;
      if (prev.client === undefined) delete process.env.DATABASE_CLIENT;
      else process.env.DATABASE_CLIENT = prev.client;
    }
  });
});
