import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { BLOCK_CSS, DesignEditor, PART_STARTERS, TEMPLATE_STARTER, type DesignValue } from '../editor/DesignEditor';
import { confirmDialog } from '../components/Dialog';
import type { SiteBrandingSettings } from '../types';
import { BusyButton } from '../components/BusyButton';
import { plainErrorMessage } from '../ui';

/** Channel the page editor listens on, so it reloads after a design is saved in this tab. */
export const DESIGN_CHANNEL = 'mayo-visual-design';

interface Props {
  postType: string;
  /** A post id, or 'template' for the post type's Theme Builder template. */
  postId: string;
  settings: SiteBrandingSettings;
}

type Block = Record<string, unknown> & { type?: string; attrs?: Record<string, unknown> };
type Mode = 'template' | 'post';
interface Template {
  enabled: boolean;
  html: string;
  css: string;
  project: Record<string, unknown> | null;
}

function newDesignId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** A template that was never designed. Its first save puts it to use unless the box is unticked first. */
export const isNewTemplate = (t: Pick<Template, 'html' | 'project'> | null): boolean => !t || (!t.html && !t.project);

const isOwnLayout = (b: Block) => b.type === 'design' && b.attrs?.layout === 'full';

function labels(postType: string) {
  if (postType === '_header') return { one: 'header', all: 'the site header' };
  if (postType === '_footer') return { one: 'footer', all: 'the site footer' };
  if (postType === '_sidebar') return { one: 'sidebar', all: 'the sidebar' };
  if (postType === '_after-post') return { one: 'area below a post', all: 'the area below every blog post' };
  if (postType === '_view-product') return { one: 'product page', all: 'every shop product page' };
  if (postType === '_view-cart') return { one: 'cart page', all: 'the cart page' };
  if (postType === '_view-course') return { one: 'course page', all: 'every course page' };
  if (postType === '_archive') return { one: 'archive', all: 'the blog, category and tag pages' };
  if (postType === 'post') return { one: 'post', all: 'all blog posts' };
  if (postType === 'page') return { one: 'page', all: 'all pages' };
  return { one: postType, all: `all ${postType} items` };
}

/** Stylesheets the live site uses, so the editor canvas looks like the real page. */
async function loadSiteStyles(path: string): Promise<string[]> {
  try {
    const res = await fetch(path, { credentials: 'same-origin' });
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return [...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]')]
      .map((l) => l.getAttribute('href') ?? '')
      .filter((h) => h.startsWith('/') && !h.startsWith('//'));
  } catch {
    return [];
  }
}

/**
 * /admin/visual/<type>/<id|template>: the visual editor on its own full-screen tab.
 * "All posts" edits the Theme Builder template for the post type; "Only this post" gives one post its
 * own layout. Without a choice, the template (global) is edited, like Elementor's Theme Builder.
 */
export function VisualDesignPage({ postType, postId, settings }: Props) {
  const isTemplateRoute = postId === 'template';
  const L = labels(postType);
  const [mode, setMode] = useState<Mode>('template');
  const [blocks, setBlocks] = useState<Block[] | null>(isTemplateRoute ? [] : null);
  const [postTitle, setPostTitle] = useState('');
  const [publicUrl, setPublicUrl] = useState<string | null>(null);
  const [template, setTemplate] = useState<Template | null>(null);
  const [useTemplate, setUseTemplate] = useState(true);
  const [canTemplate, setCanTemplate] = useState(true);
  const [widgets, setWidgets] = useState<Record<string, string>>({});
  const [siteStyles, setSiteStyles] = useState<string[] | null>(null);
  const [value, setValue] = useState<DesignValue | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [ready, setReady] = useState(false);
  // The version loaded here; the server refuses to overwrite a newer one.
  const baseUpdatedAt = useRef<string | undefined>(undefined);

  useEffect(() => {
    void (async () => {
      try {
        const [previewRes, tplRes, postRes] = await Promise.all([
          fetch(`/api/v1/design/preview/${encodeURIComponent(postType)}${isTemplateRoute ? '' : `?id=${encodeURIComponent(postId)}`}`),
          fetch(`/api/v1/design/templates/${encodeURIComponent(postType)}`),
          isTemplateRoute ? Promise.resolve(null) : fetch(`/api/v1/content/${encodeURIComponent(postType)}/${encodeURIComponent(postId)}?context=edit`),
        ]);
        const preview = (await previewRes.json()) as { data?: { post: { title: string; url: string; sample: boolean }; widgets: Record<string, string> } };
        setWidgets(preview.data?.widgets ?? {});
        const url = preview.data && !preview.data.post.sample ? preview.data.post.url : null;
        setPublicUrl(url);
        setSiteStyles(await loadSiteStyles(url ?? '/'));

        let tpl: Template | null = null;
        if (tplRes.ok) tpl = ((await tplRes.json()) as { data: { template: Template } }).data.template;
        else setCanTemplate(false);
        setTemplate(tpl);
        setUseTemplate(isNewTemplate(tpl) || Boolean(tpl?.enabled));

        let list: Block[] = [];
        if (postRes) {
          const json = (await postRes.json()) as { data?: { post: { title: string; updatedAt?: string; contentBlocks?: Block[] } }; error?: { message: string } };
          if (!postRes.ok || !json.data) throw new Error(json.error?.message ?? 'Could not load the page.');
          list = json.data.post.contentBlocks ?? [];
          setPostTitle(json.data.post.title);
          baseUpdatedAt.current = json.data.post.updatedAt;
        }
        setBlocks(list);
        // Opened from one page or post: only that one is changed. The template (all of them) is a
        // deliberate switch, because one Save would change every page (U32).
        setMode(isTemplateRoute ? 'template' : 'post');
        setReady(true);
      } catch (err) {
        setStatus({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
      }
    })();
  }, [postType, postId, isTemplateRoute]);

  // The design shown for the current mode.
  useEffect(() => {
    if (!ready || !blocks) return;
    const starter = (): DesignValue => ({ id: newDesignId(), html: PART_STARTERS[postType] ?? TEMPLATE_STARTER, css: BLOCK_CSS, project: null });
    if (mode === 'template') {
      const t = template;
      setValue(t && (t.html || t.project) ? { id: `tpl-${postType}`, html: t.html, css: t.css, project: t.project } : { ...starter(), id: `tpl-${postType}` });
    } else {
      const own = blocks.find(isOwnLayout);
      const a = (own?.attrs ?? null) as Partial<DesignValue> | null;
      if (a) setValue({ id: a.id || newDesignId(), html: a.html ?? '', css: a.css ?? '', project: (a.project as DesignValue['project']) ?? null });
      else if (template && (template.html || template.project)) setValue({ id: newDesignId(), html: template.html, css: template.css, project: template.project });
      else setValue(starter());
    }
    setEditorKey((k) => k + 1);
    // Not on `template` or `blocks`: a rebuild after each save or tick would drop newer edits and the undo steps.
  }, [mode, ready, postType]);

  const notifyEditorTab = () => {
    try {
      const channel = new BroadcastChannel(DESIGN_CHANNEL);
      channel.postMessage({ postType, postId });
      channel.close();
    } catch {
      // older browsers: the page editor shows the change after a reload
    }
  };

  const saved = (text: string) => setStatus({ kind: 'ok', text: `${text} (${new Date().toLocaleTimeString()})` });

  const save = async (next: DesignValue): Promise<boolean> => {
    setStatus(null);
    try {
      if (mode === 'template') {
        const enabled = useTemplate;
        if (enabled) {
          const go = await confirmDialog({
            title: `Change ${L.all}?`,
            message: `Visitors see this design on ${L.all} as soon as it is saved. Pages that have their own design keep it.`,
            confirmText: 'Save for all',
          });
          if (!go) return false;
        }
        const body = { enabled, html: next.html, css: next.css, project: next.project };
        const res = await fetch(`/api/v1/design/templates/${encodeURIComponent(postType)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const json = (await res.json()) as { error?: { message: string } };
        if (!res.ok) throw new Error(json.error?.message ?? 'Could not save the template.');
        setTemplate(body);
        saved(enabled ? `Saved. This design is used for ${L.all}` : 'Saved (the template is switched off)');
      } else {
        const list = blocks ?? [];
        const block: Block = { type: 'design', attrs: { ...next, layout: 'full' } };
        const updated = list.some(isOwnLayout) ? list.map((b) => (isOwnLayout(b) ? block : b)) : [...list, block];
        const res = await fetch(`/api/v1/content/${encodeURIComponent(postType)}/${encodeURIComponent(postId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contentBlocks: updated, baseUpdatedAt: baseUpdatedAt.current }),
        });
        const json = (await res.json()) as { data?: { post?: { updatedAt?: string } }; error?: { message: string } };
        if (!res.ok) throw new Error(json.error?.message ?? 'Could not save the design.');
        baseUpdatedAt.current = json.data?.post?.updatedAt ?? baseUpdatedAt.current;
        setBlocks(updated);
        notifyEditorTab();
        saved(`Saved. Only this ${L.one} uses this design`);
      }
      return true;
    } catch (err) {
      setStatus({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
      return false;
    }
  };

  const toggleTemplate = async (enabled: boolean) => {
    // Nothing is stored yet: the choice goes with the first save.
    if (!template || isNewTemplate(template)) return setUseTemplate(enabled);
    const body = { ...template, enabled };
    const res = await fetch(`/api/v1/design/templates/${encodeURIComponent(postType)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) {
      setTemplate(body);
      setUseTemplate(enabled);
      saved(enabled ? `The template is now used for ${L.all}` : `The template is off: ${L.all} use the theme's layout`);
    } else setStatus({ kind: 'error', text: 'Only admins can switch the template on or off.' });
  };

  const removeOwn = async () => {
    if (!(await confirmDialog({ title: `Remove this ${L.one}'s own design?`, message: `It goes back to the design for ${L.all}.`, confirmText: 'Remove', danger: true }))) return;
    const updated = (blocks ?? []).filter((b) => !isOwnLayout(b));
    const res = await fetch(`/api/v1/content/${encodeURIComponent(postType)}/${encodeURIComponent(postId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentBlocks: updated, baseUpdatedAt: baseUpdatedAt.current }),
    });
    const json = (await res.json()) as { data?: { post?: { updatedAt?: string } }; error?: { message: string } };
    if (!res.ok) setStatus({ kind: 'error', text: json.error?.message ?? 'Could not remove the design.' });
    else {
      baseUpdatedAt.current = json.data?.post?.updatedAt ?? baseUpdatedAt.current;
      setBlocks(updated);
      notifyEditorTab();
      setMode('template');
      saved(`Removed. This ${L.one} uses the design for ${L.all} again`);
    }
  };

  const switchMode = async (next: Mode) => {
    if (next === mode) return;
    const ok = await confirmDialog({
      title: next === 'post' ? `Design only this ${L.one}?` : `Edit the design for ${L.all}?`,
      message:
        next === 'post'
          ? `This ${L.one} gets its own design (a copy of the template to start). Changes to the template will no longer affect it.`
          : `Changes apply to ${L.all} that do not have their own design. Unsaved changes here are lost.`,
      confirmText: 'Switch',
    });
    if (ok) setMode(next);
  };

  const close = () => {
    window.close();
    window.location.href = isTemplateRoute ? '/admin/theme-builder' : `/admin/content/${postType}/edit/${postId}`;
  };

  if (!value || siteStyles === null) {
    return (
      <div className="min-h-dvh flex items-center justify-center gap-2 text-sm text-slate-400" role={status?.kind === 'error' ? 'alert' : undefined}>
        {status?.kind === 'error' ? <span className="text-red-400">{status.text}</span> : <><Loader2 className="w-4 h-4 animate-spin" /> Loading the visual editor…</>}
      </div>
    );
  }

  const hasOwn = (blocks ?? []).some(isOwnLayout);
  const toolbar = (
    <>
      {!isTemplateRoute && (
        <label className="flex items-center gap-1.5 text-xs text-slate-300">
          Design for
          <select
            value={mode}
            onChange={(e) => void switchMode(e.target.value as Mode)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
          >
            {canTemplate && <option value="template">All {L.all.replace(/^all /, '')} (template)</option>}
            <option value="post">Only this {L.one}</option>
          </select>
        </label>
      )}
      {mode === 'template' && canTemplate && (
        <label className="flex items-center gap-1.5 text-xs text-slate-300" title={`When off, ${L.all} use the theme's own layout`}>
          <input type="checkbox" checked={useTemplate} onChange={(e) => void toggleTemplate(e.target.checked)} />
          Use for {L.all}
        </label>
      )}
      {mode === 'post' && hasOwn && (
        <BusyButton type="button" onClick={() => removeOwn()} className="px-2 py-1 rounded text-xs text-slate-300 border border-slate-700 hover:bg-slate-800">
          Use the template again
        </BusyButton>
      )}
      {publicUrl && (
        <a href={publicUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-300 border border-slate-700 hover:bg-slate-800">
          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /> View
        </a>
      )}
    </>
  );

  const heading = postType.startsWith('_') ? `Design: ${L.all}` : mode === 'template' ? `Template: ${L.all}` : `Only this ${L.one}: ${postTitle}`;

  return (
    <>
      <DesignEditor
        key={editorKey}
        value={value}
        adminColor={settings.adminColor}
        title={heading}
        toolbar={toolbar}
        widgets={widgets}
        siteStyles={siteStyles}
        onSave={save}
        onClose={close}
      />
      {status && (
        <div
          role="status"
          className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] rounded-xl px-4 py-2 text-xs shadow-lg ${status.kind === 'error' ? 'bg-red-600 text-white' : 'bg-emerald-600 text-white'}`}
        >
          {status.text}
        </div>
      )}
    </>
  );
}
