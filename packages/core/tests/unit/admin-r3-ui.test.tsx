import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { roleLabel, statusLabel } from '../../src/admin/plain-labels.js';
import { healthSummary, sortHealthChecks, type SiteHealthCheckView } from '../../src/admin/components/SiteHealthCard.js';
import { NotFoundView } from '../../src/admin/views/RouteErrorViews.js';

const read = (rel: string) => readFileSync(resolve(__dirname, '../../src/admin', rel), 'utf8');

describe('admin round-3 UI leftovers (Phase 0b)', () => {
  it('U27: roles and statuses read as plain words, never slugs', () => {
    expect(roleLabel('super-admin')).toBe('Super Admin');
    expect(roleLabel('shop-manager')).toBe('Shop manager');
    expect(statusLabel('pending')).toBe('Waiting for approval');
    expect(statusLabel('approved')).toBe('Approved');
    expect(read('views/DashboardView.tsx')).not.toContain('permissions)');
    expect(read('components/AdminLayout.tsx')).toContain('roleLabel(user.role)');
  });

  it('site health: problems first and a plain summary', () => {
    const checks: SiteHealthCheckView[] = [
      { id: 'a', status: 'ok', message: 'fine' },
      { id: 'b', status: 'warn', message: 'careful' },
      { id: 'c', status: 'fail', message: 'broken' },
      { id: 'd', status: 'ok', message: 'also fine' },
    ];
    expect(sortHealthChecks(checks).map((c) => c.id)).toEqual(['c', 'b', 'a', 'd']);
    expect(healthSummary(checks)).toBe('1 problem, 1 warning, 2 checks pass');
    expect(healthSummary([])).toBe('No checks ran.');
    const card = read('components/SiteHealthCard.tsx');
    expect(card).toContain('Check again');
    expect(card).toContain('ask whoever runs the server');
  });

  it('U42/U3: comment moderation says what happened, offers Undo, delete asks first', () => {
    const src = read('views/CommentsView.tsx');
    expect(src).toContain('Approved the comment from');
    expect(src).toContain('undoStatus: comment.status');
    expect(src).toMatch(/>\s*Undo\s*</);
    expect(src).toContain('confirmDialog({');
    expect(src.indexOf('confirmDialog({')).toBeLessThan(src.indexOf("method: 'DELETE'"));
    expect(src).toContain('Back to waiting');
    expect(src).toContain('Nothing is waiting for approval.');
  });

  it('U23: the not-found screen sits on a solid card with a way back', () => {
    const html = renderToStaticMarkup(createElement(NotFoundView, { onNavigate: () => {} }));
    expect(html).toContain('glass');
    expect(html).toContain('Back to the dashboard');
    expect(html).toContain('Go back');
  });

  it('U26: dashboard welcomes first and does not repeat the email warning', () => {
    const src = read('views/DashboardView.tsx');
    expect(src.indexOf('Welcome back')).toBeLessThan(src.indexOf('<FirstStepsCard'));
    expect(src).toContain("c.id === 'email'");
    expect(src).toContain('The counts below could not be loaded.');
    expect(src).toContain('waiting for approval — review them');
  });

  it('tools: deleting a backup asks first and the empty list explains itself', () => {
    const src = read('views/ToolsView.tsx');
    expect(src).toContain("title: 'Delete this backup?'");
    expect(src.indexOf("title: 'Delete this backup?'")).toBeLessThan(src.lastIndexOf("method: 'DELETE'"));
    expect(src).toContain('No backups yet.');
    expect(src).toContain('The backup list could not be loaded.');
  });

  it('audit log: filters can be cleared and empty results say why', () => {
    const src = read('views/AuditLogView.tsx');
    expect(src).toContain('Clear filters');
    expect(src).toContain('No entries match these filters.');
    expect(src).not.toContain('placeholder="for example auth.');
  });

  it('menu: a sub-page keeps its menu item lit', () => {
    expect(read('components/AdminLayout.tsx')).toContain('currentPath.startsWith(`${path}/`)');
  });
});
