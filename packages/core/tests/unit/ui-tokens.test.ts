import { describe, it, expect } from 'vitest';
import { readUiTokens, uiTokenCss, uiTokenStyleTag } from '../../src/shared/ui-tokens.js';

describe('U92: Customise look choices (corners, buttons)', () => {
  it('defaults give no output', () => {
    expect(uiTokenCss(readUiTokens({}))).toBe('');
    expect(uiTokenStyleTag(readUiTokens({}))).toBe('');
  });

  it('a choice becomes a --mayo-* name', () => {
    expect(uiTokenCss(readUiTokens({ ui_corners: 'round', ui_buttons: 'pill' }))).toBe(':root{--mayo-radius:16px;--mayo-radius-button:999px}');
    expect(uiTokenCss(readUiTokens({ ui_corners: 'sharp' }))).toBe(':root{--mayo-radius:0}');
    expect(uiTokenStyleTag(readUiTokens({ ui_buttons: 'square' }))).toBe('<style id="mayo-ui-tokens">:root{--mayo-radius-button:0}</style>');
  });

  it('spacing becomes --mayo-space; normal gives nothing', () => {
    expect(uiTokenCss(readUiTokens({ ui_spacing: 'compact' }))).toBe(':root{--mayo-space:0.75}');
    expect(uiTokenCss(readUiTokens({ ui_spacing: 'normal' }))).toBe('');
    expect(readUiTokens({ ui_spacing: 'huge' }).spacing).toBe('normal');
  });

  it('a value that is not on the list is ignored, so nothing is injected', () => {
    const bad = readUiTokens({ ui_corners: '8px}</style><script>alert(1)</script>', ui_buttons: 'constructor' });
    expect(bad).toEqual({ corners: 'soft', buttons: 'rounded', spacing: 'normal' });
    expect(uiTokenCss(bad)).toBe('');
  });
});
