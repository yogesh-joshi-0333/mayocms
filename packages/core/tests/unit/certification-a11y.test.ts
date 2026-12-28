import { describe, it, expect } from 'vitest';
import { a11ySmoke, formatCertReport, type CertReport } from '../../src/server/services/shared/certification.js';

// #137: the accessibility smoke half of the certification suite. It is a short,
// honest list of machine-checkable basics, not a full accessibility audit.

const GOOD = `<!doctype html><html lang="en"><head><title>Home</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><h1>Welcome</h1><img src="/a.png" alt="A cat"><img src="/b.png" alt="">
<label for="q">Search</label><input id="q" type="search">
<a href="/about">About us</a></body></html>`;

describe('a11ySmoke', () => {
  it('passes a page with the basics', () => {
    expect(a11ySmoke(GOOD)).toEqual([]);
  });

  it('fails a page with no lang, no title and an image without alt', () => {
    const findings = a11ySmoke('<html><head></head><body><h1>Hi</h1><img src="/x.png"></body></html>');
    const fails = findings.filter((f) => f.severity === 'fail').map((f) => f.rule);
    expect(fails).toContain('html-lang');
    expect(fails).toContain('document-title');
    expect(fails).toContain('img-alt');
  });

  it('warns on missing viewport, several h1s, unlabelled inputs and vague links', () => {
    const html = `<html lang="en"><head><title>T</title></head><body>
      <h1>One</h1><h1>Two</h1><input type="text" name="n">
      <a href="/x">click here</a><a href="/y"></a></body></html>`;
    const warns = a11ySmoke(html).filter((f) => f.severity === 'warn').map((f) => f.rule);
    expect(warns).toContain('meta-viewport');
    expect(warns).toContain('single-h1');
    expect(warns).toContain('input-label');
    expect(warns).toContain('link-text');
  });

  it('does not count h1 or img inside comments and scripts', () => {
    const html = GOOD.replace('</body>', '<!-- <h1>hidden</h1> --><script>var s = "<img src=x>";</script></body>');
    expect(a11ySmoke(html)).toEqual([]);
  });
});

describe('formatCertReport', () => {
  it('prints one line per step and a verdict', () => {
    const report: CertReport = {
      kind: 'plugin',
      slug: 'hello',
      name: 'Hello',
      version: '1.0.0',
      ok: false,
      startedAt: '2026-12-28T00:00:00.000Z',
      durationMs: 42,
      steps: [
        { id: 'manifest', label: 'Manifest', status: 'pass', detail: 'hello 1.0.0', durationMs: 1 },
        { id: 'scan', label: 'Security scan', status: 'fail', detail: 'blocked: NO_FS_ACCESS', durationMs: 2 },
        { id: 'install', label: 'Install', status: 'skip', detail: 'not run', durationMs: 0 },
      ],
    };
    const text = formatCertReport(report);
    expect(text).toContain('plugin hello 1.0.0');
    expect(text).toContain('PASS');
    expect(text).toContain('FAIL');
    expect(text).toContain('SKIP');
    expect(text).toContain('NOT CERTIFIED');
  });
});
