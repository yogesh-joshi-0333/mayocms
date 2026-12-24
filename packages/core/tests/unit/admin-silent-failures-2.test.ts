import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const view = (name: string) => readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'views', name), 'utf8');

// R5 empty/error states, slice 2: a failed API call must show a message, not a blank list.
describe('admin comments and menus show failures (R5)', () => {
  it('comments: load, moderate and delete report errors', () => {
    const src = view('CommentsView.tsx');
    expect(src).toContain("'Could not load the comments.'");
    expect(src).toContain("'Could not update the comment.'");
    expect(src).toContain("'Could not delete the comment.'");
    expect(src).toContain('role="alert"');
  });

  it('menus: load and create report errors', () => {
    const src = view('MenusView.tsx');
    expect(src).toContain('Could not load the menus.');
    expect(src).toContain('Could not create the menu.');
  });
});
