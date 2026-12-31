import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CORE_API_PREFIXES, forgetPluginRoutes, isPluginRouteTarget, notePluginRoutes } from '../../src/server/services/plugins/plugin-routes-registry.js';
import { getRouteAction, listRouteActions, registerRouteAction, removeRouteActionsForPlugin } from '../../src/server/services/plugins/route-actions.js';
import { sendPluginFile } from '../../src/server/services/plugins/plugin-file-answer.js';
import { pluginModelInputs } from '../../src/server/services/plugins/plugin-models.js';
import { getLicence, licensedIds, saveLicence } from '../../src/server/services/marketplace/licences.js';
import {
  generateMarketplaceKeypair,
  isOfficialMarketplace,
  parseMarketplaceKeys,
  signCatalogEntry,
  signMarketplacePackage,
  verifyCatalogEntry,
  verifyPackageSignature,
} from '../../src/server/services/marketplace/package-signing.js';
import { isMayoRange, satisfiesMayo } from '../../src/server/services/shared/mayo-range.js';
import { deserializeFieldValue, validateCustomFields } from '../../src/server/services/schema/field-validator.js';
import { getDeveloperRoutePatterns, patternsOverlap, routeShapeKey, setDeveloperRoutePatterns } from '../../src/server/services/routes/developer-patterns.js';
import { deprecationHeaders } from '../../src/server/http/api-version.js';
import type { CustomFieldDefinitionRow } from '../../src/server/db/schema.js';

const def = (over: Partial<CustomFieldDefinitionRow>): CustomFieldDefinitionRow =>
  ({
    id: 'f1',
    postTypeId: 'cpt1',
    fieldKey: 'field',
    fieldLabel: 'Field',
    fieldType: 'text',
    isRequired: false,
    optionsJson: null,
    defaultValue: null,
    sortOrder: 0,
    ...over,
  }) as CustomFieldDefinitionRow;

describe('core round-20 plugin/API16 strictness', () => {
  afterEach(() => {
    for (const slug of ['jobs', 'health', 'openapi', 'shop', 'Users', '']) forgetPluginRoutes(slug);
    removeRouteActionsForPlugin('shop');
    removeRouteActionsForPlugin('a/b');
    setDeveloperRoutePatterns([]);
  });

  it('never treats a core API segment as a plugin route target', () => {
    for (const slug of ['jobs', 'health', 'openapi']) {
      expect(CORE_API_PREFIXES.has(slug), slug).toBe(true);
      notePluginRoutes(slug);
      expect(isPluginRouteTarget(slug), slug).toBe(false);
    }
    notePluginRoutes('Users');
    notePluginRoutes('');
    expect(isPluginRouteTarget('Users')).toBe(false);
    notePluginRoutes('shop');
    expect(isPluginRouteTarget('shop')).toBe(true);
  });

  it('route actions cannot be overwritten or registered under a forged plugin id', async () => {
    const first = async () => 'first';
    expect(registerRouteAction('shop', 'pay', first)).toBe(true);
    expect(registerRouteAction('shop', 'pay', async () => 'second')).toBe(false);
    await expect(getRouteAction('shop/pay')!({} as never)).resolves.toBe('first');
    expect(registerRouteAction('a/b', 'pay', first)).toBe(false);
    expect(registerRouteAction('shop', 'Bad Name', first)).toBe(false);
    expect(registerRouteAction('shop', 'ok', null as never)).toBe(false);
    expect(getRouteAction('shop/pay/extra')).toBeNull();
    expect(listRouteActions()).toEqual([{ id: 'shop/pay', plugin: 'shop', name: 'pay' }]);
  });

  it('plugin file answers refuse bad status and Windows names, and are never shared-cacheable', () => {
    const run = (status: unknown, value: unknown) => {
      const seen: { status?: number; headers?: Record<string, string>; body?: string } = {};
      const res = {
        status(code: number) {
          seen.status = code;
          return this;
        },
        set(headers: Record<string, string>) {
          seen.headers = headers;
          return this;
        },
        send(body: string) {
          seen.body = body;
          return this;
        },
      };
      sendPluginFile(res as never, status, value);
      return seen;
    };
    expect(run(201, { name: 'report.CSV', text: 'a,b' })).toMatchObject({
      status: 201,
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'private, no-store' },
      body: 'a,b',
    });
    for (const status of [99, 204, 302, 600, 200.5, Number.NaN, '200']) {
      expect(() => run(status, { name: 'a.csv', text: 'x' }), String(status)).toThrow(/status/);
    }
    expect(run(undefined, { name: 'a.csv', text: 'x' }).status).toBe(200);
    for (const name of ['CON.csv', 'nul.txt', 'a..csv', 'a.csv ', '.csv']) {
      expect(() => run(200, { name, text: 'x' }), name).toThrow(/name/);
    }
    expect(() => run(200, { name: 'a.csv', text: 42 })).toThrow(/text/);
    expect(() => run(200, { name: 'a.csv', text: 'x', extra: 1 })).toThrow(/name and text/);
  });

  it('plugin models use the parsed definition and refuse stray declaration parts', () => {
    const [model] = pluginModelInputs('shop', [
      { slug: 'orders', label: '  Orders  ', fields: [{ id: 'forged-id', name: 'total', label: ' Total ', type: 'number' }] },
    ]);
    expect(model!.label).toBe('Orders');
    expect(model!.fields[0]).not.toHaveProperty('id');
    expect(model!.fields[0]!.label).toBe('Total');
    const bad: unknown[] = [
      [
        { slug: 'orders', label: 'A', fields: [] },
        { slug: 'orders', label: 'B', fields: [] },
      ],
      [{ slug: 'orders', label: 'A', fields: [{ name: 'state', label: 'S', type: 'select', options: ['a', 'a'] }] }],
      [{ slug: 'orders', label: 'A', fields: [{ name: 'state', label: 'S', type: 'text', options: ['a'] }] }],
      [{ slug: 'orders', label: 'A', fields: [{ name: 'owner', label: 'O', type: 'text', target: 'orders' }] }],
      [{ slug: 'orders', label: 'A', fields: [{ name: 'owner', label: 'O', type: 'belongsTo', target: 'other' }] }],
    ];
    for (const models of bad) expect(() => pluginModelInputs('shop', models)).toThrow(/Invalid plugin models/);
  });

  it('damaged licence records are ignored, never crash, and cannot be saved', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r20-licence-'));
    const prev = process.env.MAYO_SECRET_KEY;
    delete process.env.MAYO_SECRET_KEY;
    try {
      mkdirSync(join(dir, 'data'), { recursive: true });
      const file = join(dir, 'data', 'licences.json');
      writeFileSync(
        file,
        JSON.stringify({
          'plugin:shop': { key: 'KEY-1234567890', origin: 'https://store.example', site: 'example.com' },
          'plugin:broken': null,
          'theme:broken': 'nope',
          'plugin:evil': { key: 42, origin: 'https://store.example', site: 'x' },
          '../escape': { key: 'KEY-1234567890', origin: 'https://store.example', site: 'x' },
          'plugin:path': { key: 'KEY-1234567890', origin: 'https://store.example/path', site: 'x' },
        })
      );
      await expect(licensedIds({} as never, dir, 'https://store.example/catalog.json')).resolves.toEqual(new Set(['plugin:shop']));
      await expect(getLicence({} as never, dir, 'plugin', 'broken', 'https://store.example/catalog.json')).resolves.toBeNull();
      await expect(getLicence({} as never, dir, 'plugin', 'shop', 'https://store.example/catalog.json')).resolves.toMatchObject({ key: 'KEY-1234567890' });
      await expect(saveLicence({} as never, dir, 'plugin', 'shop', { key: 'bad\nkey', origin: 'https://store.example', site: 'x' })).rejects.toThrow(/licence/);
      await expect(saveLicence({} as never, dir, 'plugin', '../escape', { key: 'KEY-1234567890', origin: 'https://store.example', site: 'x' })).rejects.toThrow(/licence/);
      // A damaged file is set aside even when an older damaged copy is already there.
      writeFileSync(file, '[1,2]');
      writeFileSync(`${file}.damaged`, 'older');
      await expect(licensedIds({} as never, dir, 'https://store.example/catalog.json')).resolves.toEqual(new Set());
      expect(existsSync(file)).toBe(false);
      expect(readFileSync(`${file}.damaged`, 'utf8')).toBe('older');
    } finally {
      if (prev === undefined) delete process.env.MAYO_SECRET_KEY;
      else process.env.MAYO_SECRET_KEY = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('marketplace signatures and keys must be canonical base64, and entry bytes cannot collide', () => {
    const pair = generateMarketplaceKeypair('test-key');
    const key = parseMarketplaceKeys(`test-key:${pair.publicKey}`).get('test-key')!;
    const pkg = Buffer.from('zip-bytes');
    const { signature } = signMarketplacePackage(pkg, pair.privateKeyPem);
    expect(verifyPackageSignature(pkg, signature, key)).toBe(true);
    expect(verifyPackageSignature(pkg, signature.replace(/==$/, ''), key)).toBe(false);
    expect(verifyPackageSignature(pkg, ` ${signature} `, key)).toBe(false);
    expect(verifyPackageSignature(pkg, 'A'.repeat(100_000), key)).toBe(false);
    expect(() => parseMarketplaceKeys(`test-key:${pair.publicKey.replace(/=$/, '')}`)).toThrow(/not a valid/);
    expect(() => parseMarketplaceKeys('bad key:AAAA')).toThrow(/keyId:base64/);
    expect(() => generateMarketplaceKeypair('bad:key')).toThrow(/key id/);
    expect(isOfficialMarketplace('https://user:pass@mayo.devyogesh.com/api/marketplace/catalog.json')).toBe(false);

    const entry = { slug: 'shop', price: null };
    const sig = signCatalogEntry(entry, pair.privateKeyPem);
    expect(verifyCatalogEntry({ slug: 'shop', price: Number.NaN }, sig, key)).toBe(false);
    expect(verifyCatalogEntry({ slug: 'shop', price: new Date(0) }, sig, key)).toBe(false);
    expect(() => signCatalogEntry({ slug: 'shop', price: 10n }, pair.privateKeyPem)).toThrow(/plain JSON/);
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 200; i++) deep = { a: deep };
    expect(verifyCatalogEntry(deep, sig, key)).toBe(false);
  });

  it('mayo ranges follow semver partial, caret and tilde rules', () => {
    const cases: Array<[string, string, boolean]> = [
      ['^0.0.3', '0.0.3', true],
      ['^0.0.3', '0.0.4', false],
      ['^0', '0.9.0', true],
      ['^0', '1.0.0', false],
      ['~1', '1.9.0', true],
      ['~1', '2.0.0', false],
      ['1.2', '1.2.9', true],
      ['1.2', '1.3.0', false],
      ['>1.2', '1.2.9', false],
      ['>1.2', '1.3.0', true],
      ['<=1.2', '1.2.9', true],
      ['<=1.2', '1.3.0', false],
      ['>=1.0.0', '1.0.0-beta', false],
      ['<1.0.0', '1.0.0-beta', true],
      ['>=0.1.0 <2', '1.9.0', true],
    ];
    for (const [range, version, expected] of cases) expect(satisfiesMayo(range, version), `${range} on ${version}`).toBe(expected);
    for (const range of ['', '01.2.3', '>=9999999.0.0', '>=1.0.0 || <0.5.0', 'latest']) {
      expect(isMayoRange(range), range).toBe(false);
      expect(satisfiesMayo(range, '1.0.0'), range).toBe(false);
    }
    expect(satisfiesMayo('>=1.0.0', 'not-a-version')).toBe(false);
  });

  it('custom fields fail closed on damaged definitions and coerced values', () => {
    const valid = validateCustomFields(
      [def({ fieldKey: 'when', fieldType: 'date' }), def({ id: 'f2', fieldKey: 'amount', fieldType: 'number' })],
      { when: '2027-01-31', amount: '12.50' }
    );
    expect(valid.valid).toBe(true);
    const bad: Array<[CustomFieldDefinitionRow[], Record<string, unknown>]> = [
      [[def({ fieldType: 'select', optionsJson: '{broken' })], { field: 'anything' }],
      [[def({ fieldType: 'select', optionsJson: '["a","a"]' })], { field: 'a' }],
      [[def({ fieldType: 'mystery' as never })], { field: 'x' }],
      [[def({ fieldType: 'number' })], { field: [5] }],
      [[def({ fieldType: 'number' })], { field: '0x10' }],
      [[def({ fieldType: 'date' })], { field: '2027-02-30' }],
      [[def({ fieldType: 'date' })], { field: 'Jan 1 2027' }],
      [[def({ fieldType: 'select', optionsJson: '["1"]' })], { field: 1 }],
      [[def({ fieldType: 'multiselect', optionsJson: '["a","b"]' })], { field: ['a', 'a'] }],
      [[def({ fieldType: 'relation' })], { field: [' post-1 ', 'post-1'] }],
      [[def({})], { field: 'x', typo: 'lost' }],
      [[def({}), def({ id: 'f2' })], { field: 'x' }],
    ];
    for (const [defs, input] of bad) expect(validateCustomFields(defs, input).valid, JSON.stringify(input)).toBe(false);
    const relation = validateCustomFields([def({ fieldType: 'relation' })], { field: [' post-1 '] });
    expect(relation.valid && relation.entries[0]!.serializedValue).toBe('["post-1"]');
    expect(deserializeFieldValue('number', 'Infinity')).toBe('Infinity');
    expect(deserializeFieldValue('multiselect', '{"a":1}')).toBe('{"a":1}');
  });

  it('developer route patterns are copied and trailing-slash or optional segments still overlap', () => {
    const patterns = [{ method: 'GET', path: '/products/:slug' }];
    setDeveloperRoutePatterns(patterns);
    patterns.push({ method: 'GET', path: '/injected' });
    expect(getDeveloperRoutePatterns()).toHaveLength(1);
    getDeveloperRoutePatterns().push({ method: 'GET', path: '/injected-2' });
    expect(getDeveloperRoutePatterns()).toHaveLength(1);
    expect(routeShapeKey('/products/:id/')).toBe(routeShapeKey('/products/:slug'));
    expect(routeShapeKey('/products/:id?')).not.toBe(routeShapeKey('/products/:id'));
    expect(patternsOverlap('/products/', '/products')).toBe(true);
    expect(patternsOverlap('/products/:id?', '/products')).toBe(true);
    expect(patternsOverlap('/products/:id?', '/products/abc')).toBe(true);
    expect(patternsOverlap('/products/:id', '/products')).toBe(false);
  });

  it('deprecation headers need real ISO dates in order and a safe successor', () => {
    expect(deprecationHeaders({ deprecatedAt: '2027-01-01', sunsetAt: '2027-07-01T00:00:00Z', successor: '/api/v2/posts' }).Link).toContain('/api/v2/posts');
    for (const opts of [
      { deprecatedAt: 'Jan 1 2027' },
      { deprecatedAt: '2027-02-30' },
      { deprecatedAt: '2027-07-01', sunsetAt: '2027-01-01' },
      { deprecatedAt: '2027-01-01', successor: 'javascript:alert(1)' },
      { deprecatedAt: '2027-01-01', successor: '/api/v2/posts with space' },
      { deprecatedAt: '2027-01-01', successor: '//evil.example/posts' },
    ]) {
      expect(() => deprecationHeaders(opts), JSON.stringify(opts)).toThrow();
    }
  });
});
