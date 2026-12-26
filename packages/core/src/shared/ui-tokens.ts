/**
 * @module shared/ui-tokens.ts
 * @description The look choices of Admin → Customise: corners, buttons and spacing. A choice is one of a fixed list (no free
 * text, so nothing can be injected into the page). The defaults give no output; the others become `--mayo-*` names that
 * Mayo's page parts and themes read (docs/extension-api.md).
 */

export const UI_CORNERS = { sharp: '0', soft: '8px', round: '16px' } as const;
export const UI_SPACING = { compact: '0.75', normal: '1', roomy: '1.3' } as const;
export const UI_BUTTONS = { square: '0', rounded: 'inherit', pill: '999px' } as const;

export type UiCorners = keyof typeof UI_CORNERS;
export type UiSpacing = keyof typeof UI_SPACING;
export type UiButtons = keyof typeof UI_BUTTONS;

export const DEFAULT_UI_CORNERS: UiCorners = 'soft';
export const DEFAULT_UI_BUTTONS: UiButtons = 'rounded';
export const DEFAULT_UI_SPACING: UiSpacing = 'normal';

export interface UiTokens {
  corners: UiCorners;
  buttons: UiButtons;
  spacing: UiSpacing;
}

export const isUiCorners = (v: unknown): v is UiCorners => typeof v === 'string' && Object.hasOwn(UI_CORNERS, v);
export const isUiSpacing = (v: unknown): v is UiSpacing => typeof v === 'string' && Object.hasOwn(UI_SPACING, v);
export const isUiButtons = (v: unknown): v is UiButtons => typeof v === 'string' && Object.hasOwn(UI_BUTTONS, v);

/** The saved choices; anything that is not on the list falls back to the default. */
export function readUiTokens(map: Record<string, string | undefined>): UiTokens {
  return {
    corners: isUiCorners(map.ui_corners) ? map.ui_corners : DEFAULT_UI_CORNERS,
    buttons: isUiButtons(map.ui_buttons) ? map.ui_buttons : DEFAULT_UI_BUTTONS,
    spacing: isUiSpacing(map.ui_spacing) ? map.ui_spacing : DEFAULT_UI_SPACING,
  };
}

/** `:root{...}` rules for the choices that differ from the default, or '' when there are none. */
export function uiTokenCss(tokens: UiTokens): string {
  const out: string[] = [];
  if (tokens.corners !== DEFAULT_UI_CORNERS) out.push(`--mayo-radius:${UI_CORNERS[tokens.corners]}`);
  if (tokens.buttons !== DEFAULT_UI_BUTTONS) out.push(`--mayo-radius-button:${UI_BUTTONS[tokens.buttons]}`);
  if (tokens.spacing !== DEFAULT_UI_SPACING) out.push(`--mayo-space:${UI_SPACING[tokens.spacing]}`);
  return out.length ? `:root{${out.join(';')}}` : '';
}

/** The `<style>` tag for the page head, or ''. */
export function uiTokenStyleTag(tokens: UiTokens): string {
  const css = uiTokenCss(tokens);
  return css ? `<style id="mayo-ui-tokens">${css}</style>` : '';
}
