import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Source-level checks for admin-on-a-phone (task 78): the rules that keep the
// admin usable at phone width. Real-device behaviour is not covered here.
const adminDir = fileURLToPath(new URL('../../src/admin/', import.meta.url));
const read = (p: string) => readFileSync(join(adminDir, p), 'utf8');

function adminSources(dir = adminDir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? adminSources(join(dir, e.name)) : /\.(tsx|css|html)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

describe('admin on a phone', () => {
  it('stops iOS zooming on focus and gives finger-sized targets', () => {
    const css = read('styles/index.css');
    expect(css).toContain('@media (max-width: 767px)');
    expect(css).toMatch(/input:not\(\[type='checkbox'\]\)[\s\S]*?font-size: 16px/);
    expect(css).toContain('@media (max-width: 767px) and (pointer: coarse)');
    expect(css).toContain('min-height: 2.75rem');
    expect(css).toContain('env(safe-area-inset-bottom)');
  });

  it('opts into safe-area insets and dynamic viewport height', () => {
    expect(read('index.html')).toContain('viewport-fit=cover');
    expect(read('setup.html')).toContain('viewport-fit=cover');
    for (const file of adminSources()) {
      const src = readFileSync(file, 'utf8');
      expect(src, file).not.toMatch(/(?:min-)?h-screen|\[(?:90|85|50|10)vh\]/);
    }
  });

  it('closes the phone drawer with Escape and locks the page behind it', () => {
    const layout = read('components/AdminLayout.tsx');
    expect(layout).toContain("e.key === 'Escape'");
    expect(layout).toContain("document.body.style.overflow = 'hidden'");
    expect(layout).toContain('aria-expanded={sidebarOpen}');
    expect(layout).toContain('w-[min(16rem,85vw)]');
    // Sign out is icon-only on a phone, labelled for screen readers.
    expect(layout).toContain('<span className="hidden sm:inline">Sign Out</span>');
  });

  it('closes the phone drawer when the brand goes to the dashboard', () => {
    const layout = read('components/AdminLayout.tsx');
    const brand = layout.slice(layout.indexOf("onNavigate('/admin')") - 200, layout.indexOf("onNavigate('/admin')") + 120);
    expect(brand).toContain('setSidebarOpen(false)');
  });

  it('scrolls every admin table sideways inside its card instead of the page', () => {
    for (const file of adminSources().filter((f) => f.endsWith('.tsx'))) {
      const src = readFileSync(file, 'utf8');
      if (!src.includes('<table')) continue;
      expect(src, file).toContain('overflow-x-auto');
    }
    const webhooks = read('views/WebhooksView.tsx');
    expect(webhooks.indexOf('overflow-x-auto')).toBeLessThan(webhooks.indexOf('<table'));
  });

  it('hides secondary list columns on a phone', () => {
    const list = read('views/ContentListView.tsx');
    expect(list).toContain('hidden md:table-cell">Author</th>');
    expect(list).toContain('<SortableHeader field="updatedAt" label="Updated"');
    expect(list).toContain('className="hidden md:table-cell"');
    expect(read('views/TaxonomiesView.tsx')).toContain('hidden sm:table-cell">Description</th>');
  });
});
