import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'views', 'ThemeFileEditor.tsx'), 'utf8');

describe('theme file editor shows the save scan as advisory (SECURITY.md)', () => {
  it('does not promise a plain "security-scanned" save', () => {
    expect(src).not.toMatch(/backed up and security-scanned/);
  });

  it('says the scan is a heuristic and that critical findings block the save', () => {
    expect(src).toMatch(/heuristic, not a guarantee/);
    expect(src).toMatch(/critical findings are refused/);
    expect(src).toContain('${SAVE_SCAN_NOTE}');
  });
});
