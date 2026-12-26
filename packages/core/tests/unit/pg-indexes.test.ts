import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('PostgreSQL indexes match the other databases', () => {
  it('has an index for comments by post, revisions by post, jobs by status and time, posts by author', () => {
    const dir = resolve(process.cwd(), 'src', 'server', 'db', 'pg-migrations');
    const all = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
    for (const name of ['idx_comments_post_id', 'idx_revisions_post_id', 'idx_background_jobs_status_run_at', 'idx_posts_author']) {
      expect(all, name).toContain(`"${name}"`);
    }
  });
});
