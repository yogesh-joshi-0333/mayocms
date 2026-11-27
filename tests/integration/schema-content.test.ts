import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Phase 3: Dynamic Schema & Custom Post Types API', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.ASTROPRESS_BASE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'astropress-cpt-'));
    process.env.ASTROPRESS_BASE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'astro-press.db');
    resetLoginRateLimits();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'CPT Test Site',
        adminUsername: 'admin',
        adminEmail: 'admin@cpt.test',
        adminPassword: 'Password123',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@cpt.test', password: 'Password123' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.ASTROPRESS_BASE_DIR;
    else process.env.ASTROPRESS_BASE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true });
  });

  it('seeds built-in post and page types, registers portfolio CPT with custom fields, and serves dynamic CRUD', async () => {
    // 1. Verify built-in post & page types exist
    const listRes = await fetch(`${baseUrl}/api/v1/schema/post-types`, {
      headers: { Cookie: adminCookie },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data: { items: Array<{ slug: string }> };
    };
    const slugs = listBody.data.items.map((t) => t.slug);
    expect(slugs).toContain('post');
    expect(slugs).toContain('page');

    // 2. Register a custom 'portfolio' post type
    const createCptRes = await fetch(`${baseUrl}/api/v1/schema/post-types`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        slug: 'portfolio',
        singularName: 'Portfolio Item',
        pluralName: 'Portfolios',
        icon: 'briefcase',
      }),
    });
    expect(createCptRes.status).toBe(201);
    const cptBody = (await createCptRes.json()) as {
      data: { postType: { id: string; slug: string } };
    };
    const cptId = cptBody.data.postType.id;

    // 3. Attach custom fields
    const f1 = await fetch(`${baseUrl}/api/v1/schema/post-types/${cptId}/fields`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        fieldKey: 'client_name',
        fieldLabel: 'Client Name',
        fieldType: 'text',
        isRequired: true,
      }),
    });
    expect(f1.status).toBe(201);

    const f2 = await fetch(`${baseUrl}/api/v1/schema/post-types/${cptId}/fields`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        fieldKey: 'budget',
        fieldLabel: 'Budget ($)',
        fieldType: 'number',
      }),
    });
    expect(f2.status).toBe(201);

    // 4. Reject invalid custom field value
    const badPost = await fetch(`${baseUrl}/api/v1/content/portfolio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Invalid Budget Project',
        customFields: { client_name: 'Acme', budget: 'abc' },
      }),
    });
    expect(badPost.status).toBe(400);
    const badBody = (await badPost.json()) as { error: { code: string } };
    expect(badBody.error.code).toBe('CUSTOM_FIELD_VALIDATION_ERROR');

    // 5. Create valid portfolio item
    const createPost = await fetch(`${baseUrl}/api/v1/content/portfolio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Acme Website Redesign',
        status: 'published',
        customFields: { client_name: 'Acme Corp', budget: 15000 },
      }),
    });
    expect(createPost.status).toBe(201);
    const createdBody = (await createPost.json()) as {
      data: { post: { id: string; slug: string; customFields: Record<string, unknown> } };
    };
    expect(createdBody.data.post.slug).toBe('acme-website-redesign');
    expect(createdBody.data.post.customFields.client_name).toBe('Acme Corp');
    expect(createdBody.data.post.customFields.budget).toBe(15000);

    // 6. Query dynamic list endpoint
    const listPosts = await fetch(`${baseUrl}/api/v1/content/portfolio?search=Acme`);
    expect(listPosts.status).toBe(200);
    const listPostsBody = (await listPosts.json()) as {
      data: { items: Array<{ title: string }>; pagination: { total: number } };
    };
    expect(listPostsBody.data.pagination.total).toBe(1);
    expect(listPostsBody.data.items[0]?.title).toBe('Acme Website Redesign');

    // 7. Update via PATCH & delete via DELETE
    const postId = createdBody.data.post.id;
    const patchRes = await fetch(`${baseUrl}/api/v1/content/portfolio/${postId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        customFields: { client_name: 'Acme Global', budget: 25000 },
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as {
      data: { post: { customFields: Record<string, unknown> } };
    };
    expect(patchBody.data.post.customFields.budget).toBe(25000);

    const delRes = await fetch(`${baseUrl}/api/v1/content/portfolio/${postId}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
  });
});
