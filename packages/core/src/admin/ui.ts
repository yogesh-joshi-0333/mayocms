/**
 * Admin chrome is monochrome (black primary actions on white glass), so admin buttons ignore the
 * site's brand colour. The brand colour still styles the public site and its Settings preview.
 */
export function brandStyle(_color?: string | null): { backgroundColor: string; color: string } {
  return { backgroundColor: '#111113', color: '#ffffff' };
}
