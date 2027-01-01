import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Loader2, Save, X } from 'lucide-react';
import type { Editor } from 'grapesjs';
import { BusyButton } from '../components/BusyButton';
import { confirmDialog } from '../components/Dialog';
import { ModalKeys } from '../components/ModalKeys';
import { brandStyle, plainErrorMessage } from '../ui';
import type { MediaAsset } from '../types';
import { useUnsavedGuard } from './unsaved-guard';

export interface DesignValue {
  id: string;
  html: string;
  css: string;
  project: Record<string, unknown> | null;
}

interface DesignEditorProps {
  value: DesignValue;
  adminColor?: string;
  /** Heading shown in the top bar. */
  title?: string;
  /** Extra controls in the top bar (template / this-post switch, "use for all posts", …). */
  toolbar?: ReactNode;
  /** Real values for the dynamic widgets (post title, content, …), keyed by widget name. */
  widgets?: Record<string, string>;
  /** Stylesheets of the live site, so the canvas looks like the real page. */
  siteStyles?: string[];
  /** Resolves to false when nothing was stored (cancelled or failed), so the edits still count as unsaved. */
  onSave: (value: DesignValue) => Promise<boolean>;
  onClose: () => void;
}

type BlockDef = { id: string; label: string; category: string; content: string | Record<string, unknown>; media?: string };

const icon = (path: string) =>
  `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const I = {
  section: icon('<rect x="3" y="5" width="18" height="14" rx="2"/>'),
  cols: icon('<rect x="3" y="5" width="8" height="14" rx="1"/><rect x="13" y="5" width="8" height="14" rx="1"/>'),
  cols3: icon('<rect x="2" y="5" width="6" height="14" rx="1"/><rect x="9" y="5" width="6" height="14" rx="1"/><rect x="16" y="5" width="6" height="14" rx="1"/>'),
  spacer: icon('<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"/>'),
  divider: icon('<path d="M3 12h18"/>'),
  heading: icon('<path d="M6 4v16M18 4v16M6 12h12"/>'),
  text: icon('<path d="M4 6h16M4 10h16M4 14h10M4 18h12"/>'),
  image: icon('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-8 8"/>'),
  button: icon('<rect x="3" y="8" width="18" height="8" rx="4"/>'),
  list: icon('<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'),
  quote: icon('<path d="M7 7h4v4H8c0 3 1 4 3 5M15 7h4v4h-3c0 3 1 4 3 5"/>'),
  hero: icon('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 10h12M8 14h8"/>'),
  star: icon('<path d="M12 3l2.7 5.6 6.3.9-4.5 4.4 1 6.1L12 17l-5.5 3 1-6.1L3 9.5l6.3-.9z"/>'),
  price: icon('<path d="M12 3v18M16 7H10a3 3 0 000 6h4a3 3 0 010 6H8"/>'),
  team: icon('<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20c0-3 3-5 6-5s6 2 6 5M15 15c3 0 6 1.5 6 4"/>'),
  faq: icon('<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 015 .5c0 2-2.5 2-2.5 4M12 17h.01"/>'),
  stats: icon('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  post: icon('<path d="M6 3h9l4 4v14H6z"/><path d="M9 12h6M9 16h6"/>'),
  site: icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>'),
};

/** Neutral stand-ins for the sample blocks: inline, so no visitor's browser asks another site for them. */
const SAMPLE_PICTURE = 'data:image/webp;base64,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';
const SAMPLE_PERSON = 'data:image/webp;base64,UklGRj4CAABXRUJQVlA4IDICAADQKACdASosASwBPtFoslGoJqUipBxoGQAaCWlu4XPxB8JvlfmzxoA40g9YFlA1AEHrZ4jbvb9I4JQSeq0WFyygagCD1gWUDUAQesCygagB8sLr1Fr1ZK7QKcK8J9nKRLo9Hx/OyMkY3IBKkOupQr8DfARq4i5ZQNOWzHHA05Q194xgCD1gV5r9OVLGY9ki9dBpWYpJn/gWkWx2yxroPWBZPZofCNDQ2b45oe9EDtvUTFhcsog+7hdI6lam1P//AcxacGoAieJi9nZTbRMWFyygSPH62RxZ80PBufqzF5m373ipEyCWfS28TFhciYCY8F+jL5SkAwiXV7XDQRB7JHXRLw+8PszemLGlcA60PmEMw1ABax/1mJngIPVGwh5FT2UGBgjIeLgAoj0fHtGqi9tM5jOS6202RIIGoAfQNxVIEDPcHymYVUAQeX4pYe0gAAD+/krDVrHp/hVlvDSWsen8aHriEwGZEBqPcZwhycb9xgrQ/bv9T6IVsjinKNLrZPTe+pnTeu1lN7yWHv9xds7GFqbC+oBSBBv6rRdu2EyR1VpZ+Pl7E+7IwPjxs754JJ8KC5aIoje2PyajlUA0l3WbMsJHnPIt15r89RWbwF0iQRuiQlBsm3hti8NY0vD7Rpxc/pbXn+xMp24KLTDej/zn0Lc2GAOu2d6bzfHzMQLSfmjM4HkOlK7oXT/Sj0OFQOJgfB/+Qqkm4oWr+y3EmDoBD9RPbLkFgnh1sOUaDJ64AAAA';

/** Elementor-style element library. Layout/Basic/Sections are plain HTML; Post/Site are live widgets. */
export const BLOCKS: BlockDef[] = [
  { id: 'section', label: 'Section', category: 'Layout', media: I.section, content: '<section class="m-section"><h2>Section title</h2><p>Write something here.</p></section>' },
  { id: 'container', label: 'Container', category: 'Layout', media: I.section, content: '<div class="m-container"></div>' },
  { id: 'cols-2', label: '2 columns', category: 'Layout', media: I.cols, content: '<div class="m-row"><div class="m-col"><p>Column one</p></div><div class="m-col"><p>Column two</p></div></div>' },
  { id: 'cols-3', label: '3 columns', category: 'Layout', media: I.cols3, content: '<div class="m-row"><div class="m-col"><p>One</p></div><div class="m-col"><p>Two</p></div><div class="m-col"><p>Three</p></div></div>' },
  { id: 'cols-4', label: '4 columns', category: 'Layout', media: I.cols3, content: '<div class="m-row"><div class="m-col"><p>One</p></div><div class="m-col"><p>Two</p></div><div class="m-col"><p>Three</p></div><div class="m-col"><p>Four</p></div></div>' },
  { id: 'spacer', label: 'Spacer', category: 'Layout', media: I.spacer, content: '<div class="m-spacer"></div>' },
  { id: 'divider', label: 'Divider', category: 'Layout', media: I.divider, content: '<hr class="m-divider">' },

  { id: 'heading', label: 'Heading', category: 'Basic', media: I.heading, content: '<h2>Add your heading</h2>' },
  { id: 'text', label: 'Text', category: 'Basic', media: I.text, content: '<p>Click to edit this text. Use the panel on the right to change font, size and colour.</p>' },
  { id: 'image', label: 'Image', category: 'Basic', media: I.image, content: { type: 'image', activate: true } },
  { id: 'button', label: 'Button', category: 'Basic', media: I.button, content: '<a class="m-btn" href="/">Click here</a>' },
  { id: 'list', label: 'List', category: 'Basic', media: I.list, content: '<ul class="m-list"><li>First item</li><li>Second item</li><li>Third item</li></ul>' },
  { id: 'quote', label: 'Quote', category: 'Basic', media: I.quote, content: '<blockquote class="m-quote"><p>"A memorable quote goes here."</p><footer>Name, Company</footer></blockquote>' },

  { id: 'hero', label: 'Hero', category: 'Sections', media: I.hero, content: '<section class="m-hero"><h1>Big headline that says what you do</h1><p>One sentence about the value you bring.</p><a class="m-btn" href="/contact">Get in touch</a></section>' },
  { id: 'hero-split', label: 'Hero with image', category: 'Sections', media: I.hero, content: `<section class="m-section m-row m-center"><div class="m-col"><h1>Headline next to an image</h1><p>Explain your offer in a sentence or two.</p><a class="m-btn" href="/contact">Start now</a></div><div class="m-col"><img class="m-rounded" src="${SAMPLE_PICTURE}" alt="Team at work"></div></section>` },
  { id: 'features', label: 'Features', category: 'Sections', media: I.star, content: '<section class="m-section"><h2 class="m-center-text">Why choose us</h2><div class="m-row"><div class="m-card"><h3>Fast</h3><p>Explain the benefit.</p></div><div class="m-card"><h3>Secure</h3><p>Explain the benefit.</p></div><div class="m-card"><h3>Simple</h3><p>Explain the benefit.</p></div></div></section>' },
  { id: 'image-text', label: 'Image + text', category: 'Sections', media: I.cols, content: `<section class="m-section m-row m-center"><div class="m-col"><img class="m-rounded" src="${SAMPLE_PICTURE}" alt="Project"></div><div class="m-col"><h2>Tell your story</h2><p>Use this section to explain a service, a project or your process.</p></div></section>` },
  { id: 'stats', label: 'Numbers', category: 'Sections', media: I.stats, content: '<section class="m-section"><div class="m-row m-center-text"><div class="m-col"><p class="m-stat">120+</p><p>Projects</p></div><div class="m-col"><p class="m-stat">98%</p><p>Happy clients</p></div><div class="m-col"><p class="m-stat">12</p><p>Years</p></div></div></section>' },
  { id: 'pricing', label: 'Pricing', category: 'Sections', media: I.price, content: '<section class="m-section"><h2 class="m-center-text">Pricing</h2><div class="m-row"><div class="m-card m-center-text"><h3>Starter</h3><p class="m-stat">$19</p><ul class="m-list"><li>1 site</li><li>Email support</li></ul><a class="m-btn" href="/contact">Choose</a></div><div class="m-card m-center-text m-featured"><h3>Pro</h3><p class="m-stat">$49</p><ul class="m-list"><li>5 sites</li><li>Priority support</li></ul><a class="m-btn" href="/contact">Choose</a></div><div class="m-card m-center-text"><h3>Agency</h3><p class="m-stat">$99</p><ul class="m-list"><li>Unlimited sites</li><li>Phone support</li></ul><a class="m-btn" href="/contact">Choose</a></div></div></section>' },
  { id: 'team', label: 'Team', category: 'Sections', media: I.team, content: `<section class="m-section"><h2 class="m-center-text">Our team</h2><div class="m-row m-center-text"><div class="m-col"><img class="m-avatar" src="${SAMPLE_PERSON}" alt="Team member"><h3>Name</h3><p>Role</p></div><div class="m-col"><img class="m-avatar" src="${SAMPLE_PERSON}" alt="Team member"><h3>Name</h3><p>Role</p></div><div class="m-col"><img class="m-avatar" src="${SAMPLE_PERSON}" alt="Team member"><h3>Name</h3><p>Role</p></div></div></section>` },
  { id: 'testimonial', label: 'Testimonial', category: 'Sections', media: I.quote, content: '<section class="m-section m-center-text"><blockquote class="m-quote"><p>"Working with them was a pleasure. Highly recommended."</p><footer>Name, Company</footer></blockquote></section>' },
  { id: 'faq', label: 'FAQ', category: 'Sections', media: I.faq, content: '<section class="m-section"><h2>Frequently asked questions</h2><details class="m-faq"><summary>What do you offer?</summary><p>Answer the question here.</p></details><details class="m-faq"><summary>How long does it take?</summary><p>Answer the question here.</p></details><details class="m-faq"><summary>How much does it cost?</summary><p>Answer the question here.</p></details></section>' },
  { id: 'cta', label: 'Call to action', category: 'Sections', media: I.button, content: '<section class="m-cta"><h2>Ready to start?</h2><p>Tell visitors what to do next.</p><a class="m-btn" href="/contact">Contact us</a></section>' },

  { id: 'w-title', label: 'Post title', category: 'Post', media: I.post, content: '<h1 data-mayo-widget="post-title"></h1>' },
  { id: 'w-content', label: 'Post content', category: 'Post', media: I.post, content: '<div data-mayo-widget="post-content"></div>' },
  { id: 'w-excerpt', label: 'Post excerpt', category: 'Post', media: I.post, content: '<p data-mayo-widget="post-excerpt"></p>' },
  { id: 'w-image', label: 'Featured image', category: 'Post', media: I.image, content: '<img data-mayo-widget="post-featured-image" class="m-rounded" alt="">' },
  { id: 'w-meta', label: 'Post info', category: 'Post', media: I.post, content: '<p class="m-meta">By <span data-mayo-widget="post-author"></span> · <span data-mayo-widget="post-date"></span></p>' },
  { id: 'w-author', label: 'Author', category: 'Post', media: I.team, content: '<span data-mayo-widget="post-author"></span>' },
  { id: 'w-date', label: 'Date', category: 'Post', media: I.post, content: '<span data-mayo-widget="post-date"></span>' },
  { id: 'w-cats', label: 'Categories', category: 'Post', media: I.list, content: '<div data-mayo-widget="post-categories"></div>' },
  { id: 'w-tags', label: 'Tags', category: 'Post', media: I.list, content: '<div data-mayo-widget="post-tags"></div>' },
  { id: 'w-site-title', label: 'Site title', category: 'Site', media: I.site, content: '<p data-mayo-widget="site-title"></p>' },
  { id: 'w-tagline', label: 'Tagline', category: 'Site', media: I.site, content: '<p data-mayo-widget="site-tagline"></p>' },
  { id: 'w-logo', label: 'Site logo', category: 'Site', media: I.image, content: '<div data-mayo-widget="site-logo"></div>' },
  { id: 'w-menu', label: 'Menu', category: 'Site', media: I.list, content: '<nav class="m-menu" data-mayo-widget="site-menu"></nav>' },
  { id: 'w-recent', label: 'Recent posts', category: 'Site', media: I.list, content: '<div class="m-recent" data-mayo-widget="recent-posts"></div>' },
  { id: 'w-cart', label: 'Cart link', category: 'Site', media: I.list, content: '<div class="m-cart" data-mayo-widget="cart"></div>' },
  { id: 'w-header', label: 'Header bar', category: 'Site', media: I.section, content: '<header class="m-header"><a class="m-brand" href="/" data-mayo-widget="site-logo"></a><nav aria-label="Main" class="m-menu" data-mayo-widget="site-menu"></nav></header>' },
  { id: 'w-footer', label: 'Footer bar', category: 'Site', media: I.section, content: '<footer class="m-footer"><nav aria-label="Footer" class="m-menu" data-mayo-widget="site-menu"></nav><p>© <span data-mayo-widget="site-title"></span>. All rights reserved.</p></footer>' },
  { id: 'w-form', label: 'Form', category: 'Basic', media: I.list, content: '<div class="m-form" data-mayo-widget="form" data-mayo-form=""></div>' },
  { id: 'w-shortcode', label: 'Shortcode', category: 'Basic', media: I.list, content: '<div class="m-shortcode" data-mayo-widget="shortcode" data-mayo-shortcode=""></div>' },
  { id: 'w-section', label: 'Saved section', category: 'Basic', media: I.section, content: '<div class="m-saved-section" data-mayo-widget="section" data-mayo-section=""></div>' },
  { id: 'w-archive-title', label: 'Archive title', category: 'Archive', media: I.heading, content: '<h1 data-mayo-widget="archive-title"></h1>' },
  { id: 'w-posts-grid', label: 'Posts grid', category: 'Archive', media: I.cols3, content: '<div class="m-grid" data-mayo-widget="posts-grid"></div>' },
];

export const BLOCK_CSS = `
.m-section{padding:56px 24px;max-width:1140px;margin:0 auto}
.m-container{padding:24px;min-height:80px}
.m-hero{padding:96px 24px;text-align:center;background:#f4f4f5}
.m-hero h1{font-size:46px;line-height:1.1;margin:0 0 16px}
.m-row{display:flex;flex-wrap:wrap;gap:28px}
.m-center{align-items:center}
.m-center-text{text-align:center}
.m-col,.m-card{flex:1 1 220px}
.m-card{padding:28px;border:1px solid #e4e4e7;border-radius:14px;background:#fff}
.m-featured{border-color:#111113;box-shadow:0 10px 30px rgba(0,0,0,.08)}
.m-btn{display:inline-block;padding:12px 22px;border-radius:10px;background:#111113;color:#fff;text-decoration:none;font-weight:600}
.m-cta{padding:64px 24px;text-align:center;background:#111113;color:#fff}
.m-cta .m-btn{background:#fff;color:#111113}
.m-quote{margin:24px auto;max-width:720px;padding:24px;border-left:4px solid #111113;font-size:20px}
.m-spacer{height:48px}
.m-divider{border:0;border-top:1px solid #e4e4e7;margin:24px 0}
.m-list{padding-left:20px;line-height:1.8}
.m-stat{font-size:40px;font-weight:800;margin:0}
.m-rounded{border-radius:14px;max-width:100%;height:auto}
.m-avatar{width:120px;height:120px;border-radius:50%;object-fit:cover}
.m-faq{border:1px solid #e4e4e7;border-radius:10px;padding:14px 18px;margin:10px 0}
.m-faq summary{font-weight:600;cursor:pointer}
.m-meta{color:#71717a;font-size:14px}
.m-menu a{margin-right:16px;text-decoration:none;color:inherit}
.m-brand{font-weight:700;font-size:18px;text-decoration:none;color:inherit}
.m-recent ul{padding-left:18px;line-height:1.9}
.m-recent a{color:inherit}
.m-side h2{font-size:18px;margin:24px 0 8px}
img{max-width:100%;height:auto}
.m-header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:24px;padding:18px 32px;border-bottom:1px solid #e4e4e7;background:#fff}
.m-header img{max-height:44px;width:auto}
.m-footer{padding:40px 32px;text-align:center;background:#111113;color:#e4e4e7}
.m-footer a{color:#e4e4e7}
.m-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:24px}
.mayo-card{border:1px solid #e4e4e7;border-radius:14px;overflow:hidden;background:#fff;padding-bottom:16px}
.mayo-card img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block}
.mayo-card h3,.mayo-card p{margin:12px 16px 0}
.mayo-card h3 a{text-decoration:none;color:inherit}
.mayo-card-date{color:#71717a;font-size:13px}
`;

/** Starting layouts for the site-wide Theme Builder parts. */
export const PART_STARTERS: Record<string, string> = {
  _header: '<header class="m-header"><a class="m-brand" href="/" data-mayo-widget="site-logo"></a><nav aria-label="Main" class="m-menu" data-mayo-widget="site-menu"></nav></header>',
  _footer: '<footer class="m-footer"><nav aria-label="Footer" class="m-menu" data-mayo-widget="site-menu"></nav><p>© <span data-mayo-widget="site-title"></span>. All rights reserved.</p></footer>',
  _sidebar: '<aside class="m-side"><h2>About</h2><p data-mayo-widget="site-tagline"></p><h2>Recent posts</h2><div class="m-recent" data-mayo-widget="recent-posts"></div></aside>',
  '_after-post': '<section class="m-section"><h2>Keep reading</h2><div class="m-recent" data-mayo-widget="recent-posts"></div></section>',
  _archive: '<section class="m-section"><h1 data-mayo-widget="archive-title"></h1><div class="m-grid" data-mayo-widget="posts-grid"></div></section>',
  // Plugin pages: the page title and the plugin's own part (the post-content widget), no author or date.
  '_view-product': '<section class="m-section"><h1 data-mayo-widget="post-title"></h1><div data-mayo-widget="post-content"></div></section>',
  '_view-cart': '<section class="m-section"><h1 data-mayo-widget="post-title"></h1><div data-mayo-widget="post-content"></div></section>',
  '_view-course': '<section class="m-section"><h1 data-mayo-widget="post-title"></h1><div data-mayo-widget="post-content"></div></section>',
  // Pages have no author or date line (U32).
  page: '<section class="m-section"><h1 data-mayo-widget="post-title"></h1><img data-mayo-widget="post-featured-image" class="m-rounded" alt=""><div data-mayo-widget="post-content"></div></section>',
};

/** Default layout for a new single-post / page template. */
export const TEMPLATE_STARTER = `<section class="m-section"><div data-mayo-widget="post-categories" class="m-meta"></div><h1 data-mayo-widget="post-title"></h1><p class="m-meta">By <span data-mayo-widget="post-author"></span> · <span data-mayo-widget="post-date"></span></p><img data-mayo-widget="post-featured-image" class="m-rounded" alt=""><div data-mayo-widget="post-content"></div></section>`;

/** `post-featured-image` → "Featured image", as the element list names it. */
const WIDGET_LABELS = new Map(BLOCKS.flatMap((b) => {
  const widgets = typeof b.content === 'string' ? [...b.content.matchAll(/data-mayo-widget="([a-z-]+)"/g)] : [];
  return widgets.length === 1 ? [[widgets[0]![1]!, b.label] as const] : [];
}));

const CANVAS_CSS = `
.mayo-submenu{display:inline-block;vertical-align:top;margin-right:16px}
[data-mayo-widget]{outline:1px dashed rgba(139,92,246,.6);outline-offset:2px;min-height:18px}
[data-mayo-widget]:empty::before{content:attr(data-mayo-label);color:#8b5cf6;font:500 12px system-ui;opacity:.8}
img[data-mayo-widget]:not([src]),img[data-mayo-widget][src=""]{display:block;min-height:160px;background:#f5f3ff}
`;

/** Full-screen visual editor (GrapesJS, loaded only when opened). */
export function DesignEditor({ value, adminColor, title = 'Visual design', toolbar, widgets = {}, siteStyles = [], onSave, onClose }: DesignEditorProps) {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const widgetsRef = useRef(widgets);
  widgetsRef.current = widgets;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const guard = useUnsavedGuard(dirty ? 'changed' : 'saved', true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [{ default: grapesjs }] = await Promise.all([import('grapesjs'), import('grapesjs/dist/css/grapes.min.css'), import('./grapes-icons.css')]);
        if (cancelled || !holderRef.current) return;
        let assets: Array<{ src: string; name: string }> = [];
        try {
          const res = await fetch('/api/v1/media?limit=100');
          const json = (await res.json()) as { data?: { items: MediaAsset[] } };
          assets = (json.data?.items ?? [])
            .filter((m) => m.mimeType.startsWith('image/'))
            .map((m) => ({ src: m.variants.large ?? m.url, name: m.altText || m.originalName }));
        } catch {
          // images can still be added by URL
        }
        // The site's forms, for the Form widget's "Form" setting.
        let forms: Array<{ slug: string; name: string }> = [];
        try {
          const res = await fetch('/api/v1/forms');
          const json = (await res.json()) as { data?: { items: Array<{ slug: string; name: string }> } };
          forms = json.data?.items ?? [];
        } catch {
          // no forms: the widget asks to create one
        }
        const formName = (slug: string) => forms.find((f) => f.slug === slug)?.name;
        const widgetPlugin = (ed: Editor) => {
          // Live widgets: the saved HTML is an empty marker; the canvas shows the real value.
          ed.DomComponents.addType('mayo-widget', {
            isComponent: (el: HTMLElement) => (el?.getAttribute?.('data-mayo-widget') ? { type: 'mayo-widget' } : false),
            model: {
              defaults: { droppable: false, editable: false, components: '', traits: [] },
              init(this: { getAttributes(): Record<string, string>; set(k: string, v: unknown): void; on(e: string, f: () => void): void; view?: { render(): void } }) {
                if (this.getAttributes()['data-mayo-widget'] === 'form') {
                  this.set('traits', [
                    {
                      type: 'select',
                      name: 'data-mayo-form',
                      label: 'Form',
                      options: [{ id: '', name: forms.length ? 'Choose a form' : 'No forms yet (Admin → Forms)' }, ...forms.map((f) => ({ id: f.slug, name: f.name }))],
                    },
                  ]);
                  this.on('change:attributes', () => this.view?.render());
                }
                if (this.getAttributes()['data-mayo-widget'] === 'section') {
                  // A section saved once (Theme Builder, name `_section-<name>`) and used on many pages.
                  this.set('traits', [{ type: 'text', name: 'data-mayo-section', label: 'Section name', placeholder: 'promo-banner' }]);
                  this.on('change:attributes', () => this.view?.render());
                }
                if (this.getAttributes()['data-mayo-widget'] === 'shortcode') {
                  // A plugin shortcode such as [pricing plan="pro"]; the plugin's HTML shows on the live page.
                  this.set('traits', [{ type: 'text', name: 'data-mayo-shortcode', label: 'Shortcode', placeholder: '[name attr="value"]' }]);
                  this.on('change:attributes', () => this.view?.render());
                }
              },
            },
            view: {
              onRender({ el }: { el: HTMLElement }) {
                const name = el.getAttribute('data-mayo-widget') ?? '';
                el.setAttribute('data-mayo-label', WIDGET_LABELS.get(name) ?? name);
                if (name === 'shortcode') {
                  const code = (el.getAttribute('data-mayo-shortcode') ?? '').trim();
                  el.innerHTML = code
                    ? `<div style="padding:20px;border:1px dashed #8b5cf6;border-radius:10px;font:14px system-ui"><strong>Shortcode: ${code.replace(/</g, '&lt;')}</strong><br><span style="color:#6b7280">The plugin's output shows on the live page.</span></div>`
                    : '<div style="padding:20px;border:1px dashed #8b5cf6;border-radius:10px;font:14px system-ui;color:#6d28d9">Select this element and type a shortcode in the settings (gear) panel.</div>';
                  return;
                }
                if (name === 'section') {
                  const slug = (el.getAttribute('data-mayo-section') ?? '').trim();
                  el.innerHTML = slug
                    ? `<div style="padding:20px;border:1px dashed #8b5cf6;border-radius:10px;font:14px system-ui"><strong>Saved section: ${slug.replace(/</g, '&lt;')}</strong><br><span style="color:#6b7280">Its design shows on the live page.</span></div>`
                    : '<div style="padding:20px;border:1px dashed #8b5cf6;border-radius:10px;font:14px system-ui;color:#6d28d9">Select this element and type the name of a saved section in the settings (gear) panel.</div>';
                  return;
                }
                if (name === 'form') {
                  const slug = el.getAttribute('data-mayo-form') ?? '';
                  const label = slug ? formName(slug) ?? slug : '';
                  el.innerHTML = label
                    ? `<div style="padding:20px;border:1px dashed #8b5cf6;border-radius:10px;font:14px system-ui"><strong>Form: ${label.replace(/</g, '&lt;')}</strong><br><span style="color:#6b7280">Its fields show on the live page.</span></div>`
                    : '<div style="padding:20px;border:1px dashed #8b5cf6;border-radius:10px;font:14px system-ui;color:#6d28d9">Select this element and choose a form in the settings (gear) panel.</div>';
                  return;
                }
                const val = widgetsRef.current[name] ?? '';
                if (el.tagName === 'IMG') {
                  if (val) (el as HTMLImageElement).src = val;
                } else {
                  el.innerHTML = val;
                }
              },
            },
          });
        };
        const editor = grapesjs.init({
          container: holderRef.current,
          height: '100%',
          width: 'auto',
          fromElement: false,
          storageManager: false,
          telemetry: false, // the library would send usage data to its maker
          cssIcons: '', // no Font Awesome from a CDN (CSP); own icons in grapes-icons.css
          plugins: [widgetPlugin],
          assetManager: { assets, upload: false },
          // A click adds the element too: dragging is hard on a touch pad and impossible on a phone.
          blockManager: { appendOnClick: true },
          deviceManager: {
            devices: [
              { id: 'desktop', name: 'Desktop', width: '' },
              { id: 'tablet', name: 'Tablet', width: '820px', widthMedia: '992px' },
              { id: 'mobile', name: 'Mobile', width: '390px', widthMedia: '600px' },
            ],
          },
          canvas: { styles: siteStyles },
          ...(value.project ? { projectData: value.project } : { components: value.html || '', style: value.css || BLOCK_CSS }),
        });
        for (const b of BLOCKS) {
          editor.BlockManager.add(b.id, { label: b.label, category: b.category, content: b.content as never, media: b.media });
        }
        editor.on('load', () => {
          const doc = editor.Canvas.getDocument();
          if (doc) {
            const style = doc.createElement('style');
            style.textContent = CANVAS_CSS;
            doc.head.appendChild(style);
          }
          // Start on the element library, like Elementor.
          editor.Commands.run('open-blocks');
        });
        editor.on('update', () => setDirty(true));
        editorRef.current = editor;
        setLoading(false);
      } catch (err) {
        setError(plainErrorMessage(err, 'Something went wrong. Try again.'));
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      editorRef.current?.destroy();
      editorRef.current = null;
    };
    // Load once per open (the parent remounts with a key to switch designs).
  }, []);

  const save = async () => {
    const editor = editorRef.current;
    if (!editor) return;
    setDirty(false); // before the request, so an edit made while it runs is unsaved again
    const stored = await onSave({
      id: value.id,
      html: editor.getHtml(),
      css: editor.getCss({ avoidProtected: true }) ?? '',
      project: editor.getProjectData() as unknown as Record<string, unknown>,
    });
    if (!stored) setDirty(true);
  };

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Close without saving?', message: 'Your changes to this design are lost.', confirmText: 'Discard', danger: true }))) return;
    guard.forget();
    onClose();
  };

  return (
    <div className="fixed inset-0 !m-0 z-50 flex flex-col bg-slate-950" role="dialog" aria-modal="true" aria-label={title}>
      {/* Escape closes (close() asks about unsaved work), Tab stays inside, focus starts on Close and returns to the opener. */}
      <ModalKeys onClose={() => void close()} askBeforeClose={false} />
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 border-b border-slate-800">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-slate-100 truncate">{title}</h2>
          <p className="text-[11px] text-slate-400">Click or drag an element from the right panel to add it. Click anything on the page to edit text and style. Purple outlines are live content.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {toolbar}
          <BusyButton onClick={save} disabled={loading || !!error} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-50" style={brandStyle(adminColor)}>
            <Save className="w-3.5 h-3.5" aria-hidden="true" /> Save
          </BusyButton>
          <button type="button" data-autofocus onClick={() => void close()} className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800" aria-label="Close visual editor">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      {loading && (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading the visual editor…
        </div>
      )}
      {error && <p className="m-4 text-sm text-red-400" role="alert">The visual editor could not start: {error}</p>}
      <div ref={holderRef} className="flex-1 min-h-0 bg-white" />
    </div>
  );
}
