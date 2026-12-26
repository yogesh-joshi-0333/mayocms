import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  OPENAPI_FILE,
  ROUTE_FILES_EXCLUDED,
  ROUTE_MOUNTS,
  buildOpenApi,
  openApiJson,
} from '../../src/server/http/openapi.js';

const serverDir = join(__dirname, '../../src/server');

describe('OpenAPI description (G-B2)', () => {
  it('committed openapi/openapi.json matches the routes (run `npm run openapi:gen` to refresh)', () => {
    expect(readFileSync(OPENAPI_FILE, 'utf8')).toBe(openApiJson(buildOpenApi()));
  });

  it('is OpenAPI 3.1 with operations, auth and path parameters', () => {
    const doc = buildOpenApi();
    expect(doc.openapi).toBe('3.1.0');
    const del = doc.paths['/api/v1/taxonomies/terms/{termId}']?.delete as Record<string, unknown>;
    expect(del['x-permissions']).toEqual(['terms:manage']);
    expect(del.security).toBeTruthy();
    expect((del.parameters as Array<{ name: string }>)[0].name).toBe('termId');
    expect(doc.paths['/api/v1/health']?.get).toBeTruthy();
  });

  it('every route file is mounted in the spec or explicitly excluded', () => {
    const known = new Set([...Object.keys(ROUTE_MOUNTS), ...ROUTE_FILES_EXCLUDED]);
    const unlisted = readdirSync(join(serverDir, 'routes'))
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `routes/${f}`)
      .filter((f) => /\brouter\.(get|post|put|patch|delete)\(/.test(readFileSync(join(serverDir, f), 'utf8')))
      .filter((f) => !known.has(f));
    expect(unlisted).toEqual([]);
  });
});

describe('API explorer', () => {
  it('lists every operation with no script or outside asset', async () => {
    const { renderApiExplorer } = await import('../../src/server/http/openapi.js');
    const doc = buildOpenApi();
    const html = renderApiExplorer(doc);
    expect(html).toContain('/api/v1/health');
    expect(html).not.toMatch(/<script|https?:\/\/(?!localhost)/);
    const ops = Object.values(doc.paths).reduce((n, m) => n + Object.keys(m).length, 0);
    expect((html.match(/<li id=/g) ?? []).length).toBe(ops);
  });
});
