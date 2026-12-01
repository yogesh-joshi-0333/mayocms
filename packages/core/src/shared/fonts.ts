/**
 * Fixed list of system font stacks for the public theme (no external web-font downloads).
 */
export const FONT_FAMILY_KEYS = ['system', 'serif', 'rounded', 'mono'] as const;
export type FontFamilyKey = (typeof FONT_FAMILY_KEYS)[number];

export const FONT_FAMILY_LABELS: Record<FontFamilyKey, string> = {
  system: 'System Sans (Default)',
  serif: 'Editorial Serif',
  rounded: 'Rounded Sans',
  mono: 'Monospace',
};

export const FONT_STACKS: Record<FontFamilyKey, string> = {
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  serif: "Georgia, Cambria, 'Times New Roman', Times, serif",
  rounded:
    "ui-rounded, 'Hiragino Maru Gothic ProN', Quicksand, Comfortaa, Manjari, 'Arial Rounded MT', Calibri, sans-serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
};

export function isFontFamilyKey(value: unknown): value is FontFamilyKey {
  return typeof value === 'string' && (FONT_FAMILY_KEYS as readonly string[]).includes(value);
}
