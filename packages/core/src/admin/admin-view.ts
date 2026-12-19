/**
 * Admin views: the same admin, drawn in a different style. A view changes only the look (colours of text and surfaces,
 * corner radius, shadows, sidebar and top bar style, text size) and never what a screen does. The admin colour
 * (palette button) keeps colouring primary buttons in every view.
 *
 * A view is one attribute on <html> (`data-admin-view`) plus a set of colour tokens set here. The rules that are not
 * colours live in styles/index.css under the same attribute. The choice is personal and kept in this browser.
 */

export const ADMIN_VIEW_IDS = ['glass', 'classic', 'commerce'] as const;
export type AdminViewId = (typeof ADMIN_VIEW_IDS)[number];

export const DEFAULT_ADMIN_VIEW: AdminViewId = 'glass';
export const ADMIN_VIEW_STORAGE_KEY = 'mayo.adminView';

export interface AdminViewInfo {
  label: string;
  description: string;
  /** Colour tokens ("r g b" for the rgb(var(--x)) ones, a colour for the page background) this view sets. */
  tokens: Record<string, string>;
  /** Mini preview colours for the picker: canvas, sidebar, card, accent. */
  preview: { canvas: string; sidebar: string; card: string; accent: string };
}

export const ADMIN_VIEWS: Record<AdminViewId, AdminViewInfo> = {
  glass: {
    label: 'Glass',
    description: 'Soft frosted cards and a graphite sidebar. The default look.',
    tokens: {},
    preview: { canvas: '#efeff1', sidebar: '#2d2d31', card: '#ffffff', accent: '#18181b' },
  },
  classic: {
    label: 'Classic',
    description: 'Flat white panels, a dark menu and compact text. Familiar for people who publish a lot.',
    tokens: {
      '--ink-100': '17 24 39',
      '--ink-200': '31 41 55',
      '--ink-300': '45 55 72',
      '--ink-400': '63 73 90',
      '--ink-500': '82 91 105',
      '--ink-600': '107 114 128',
      '--ink-700': '209 213 219',
      '--ink-800': '229 231 235',
      '--ink-900': '255 255 255',
      '--ink-950': '255 255 255',
      '--blue-200': '30 58 138',
      '--blue-300': '29 78 216',
      '--blue-400': '37 99 235',
      '--page-top': '#f1f3f5',
      '--page-bottom': '#f1f3f5',
      '--focus-ring': '#2563eb',
    },
    preview: { canvas: '#f1f3f5', sidebar: '#1f2937', card: '#ffffff', accent: '#2563eb' },
  },
  commerce: {
    label: 'Commerce',
    description: 'A dark frame around a roomy white work area, with flat cards. Made for managing a shop.',
    tokens: {
      '--ink-100': '32 33 36',
      '--ink-200': '48 49 52',
      '--ink-300': '62 64 68',
      '--ink-400': '80 83 89',
      '--ink-500': '97 102 110',
      '--ink-600': '128 133 142',
      '--ink-700': '201 204 207',
      '--ink-800': '225 227 229',
      '--ink-900': '255 255 255',
      '--ink-950': '255 255 255',
      '--blue-200': '19 78 74',
      '--blue-300': '15 118 110',
      '--blue-400': '15 118 110',
      '--page-top': '#0b0b0c',
      '--page-bottom': '#0b0b0c',
      '--focus-ring': '#0f766e',
    },
    preview: { canvas: '#0b0b0c', sidebar: '#0b0b0c', card: '#ffffff', accent: '#0f766e' },
  },
};

export function isAdminViewId(value: unknown): value is AdminViewId {
  return typeof value === 'string' && (ADMIN_VIEW_IDS as readonly string[]).includes(value);
}

/** The saved choice, or the default when nothing valid is saved (or storage is blocked). */
export function getStoredAdminView(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): AdminViewId {
  try {
    const value = storage?.getItem(ADMIN_VIEW_STORAGE_KEY);
    return isAdminViewId(value) ? value : DEFAULT_ADMIN_VIEW;
  } catch {
    return DEFAULT_ADMIN_VIEW;
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

const ALL_TOKEN_NAMES = [...new Set(Object.values(ADMIN_VIEWS).flatMap((v) => Object.keys(v.tokens)))];

/** Draws the admin in this view. `remember` saves the choice in this browser. Unknown ids fall back to the default. */
export function applyAdminView(
  id: unknown,
  options: { root?: HTMLElement; storage?: Pick<Storage, 'setItem'>; remember?: boolean } = {},
): AdminViewId {
  const view = isAdminViewId(id) ? id : DEFAULT_ADMIN_VIEW;
  const root = options.root ?? (typeof document === 'undefined' ? undefined : document.documentElement);
  if (root) {
    root.dataset.adminView = view;
    for (const name of ALL_TOKEN_NAMES) {
      const value = ADMIN_VIEWS[view].tokens[name];
      if (value === undefined) root.style.removeProperty(name);
      else root.style.setProperty(name, value);
    }
  }
  if (options.remember) {
    try {
      (options.storage ?? safeStorage())?.setItem(ADMIN_VIEW_STORAGE_KEY, view);
    } catch {
      // Storage blocked (private mode): the choice lasts until the page is closed.
    }
  }
  return view;
}
