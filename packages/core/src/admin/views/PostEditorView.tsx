import { brandStyle, plainErrorMessage } from '../ui';
import { fetchAllItems } from '../fetch-all';
import { formatSiteDateTime, isoToSiteInput, siteInputToIso, tomorrowSiteInput } from '../../shared/site-date';
import { alertDialog, confirmDialog } from '../components/Dialog';
import { DESIGN_CHANNEL } from './VisualDesignPage';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Eye, History, Loader2, Palette, RotateCcw, Save } from 'lucide-react';
import { TipTapEditor, type TipTapEditorHandle } from '../editor/TipTapEditor';
import { publishAltCheck } from '../editor/editor-a11y';
import { MissingAltPanel, ScheduleFailurePanel, type ScheduleFailure } from '../editor/EditorPanels';
import { SeoGuidancePanel } from '../components/SeoGuidancePanel';
import { EditorialPanel, RevisionCompare } from '../editor/EditorialPanel';
import { useUnsavedGuard } from '../editor/unsaved-guard';
import { classifySaveProblem, draftDiffers, draftKey, dropDraft, keepDraft, readDraft, saveProblemMessage, type LocalDraft } from '../editor/local-draft';
import { autosaveBanner, autosaveDiffers, autosavePayload, type ServerAutosave } from '../editor/server-autosave';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import { filterTerms, flattenTerms } from '../taxonomy-tree';
import { CustomFieldInput } from '../components/CustomFieldInput';
import { LanguageCard } from '../components/LanguageCard';
import type {
  ContentPostItem,
  CustomPostType,
  PostRevision,
  SiteBrandingSettings,
} from '../types';
import { BusyButton } from '../components/BusyButton';
import { adminDateTime } from '../admin-dates';

interface TermOption {
  id: string;
  name: string;
  slug: string;
  taxonomySlug: string;
  parentId?: string | null;
}

interface PostEditorViewProps {
  postType: CustomPostType;
  postId?: string;
  settings: SiteBrandingSettings;
  onBack: () => void;
  /** Called with the new id after a first save, so the editor stays open on the saved item. */
  onCreated?: (id: string) => void;
  /** Whether this person may make a post live. Without it the Publish button and the live statuses are hidden (U17). */
  canPublish?: boolean;
}

export function PostEditorView({ postType, postId, settings, onBack, onCreated, canPublish = true }: PostEditorViewProps) {
  const isEditing = Boolean(postId);
  const [loading, setLoading] = useState(isEditing);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** An existing post that could not be opened (e.g. someone else's): show the reason, not an empty editor. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(() => {
    // A first save opens the saved item in this editor and leaves its message here (U10).
    if (!postId) return null;
    try {
      const text = sessionStorage.getItem('mayo:saved-message');
      if (text) sessionStorage.removeItem('mayo:saved-message');
      return text;
    } catch {
      return null;
    }
  });

  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [seoTitle, setSeoTitle] = useState('');
  const [seoDescription, setSeoDescription] = useState('');
  const [ogImage, setOgImage] = useState('');
  const [canonicalUrl, setCanonicalUrl] = useState('');
  const [seoRobots, setSeoRobots] = useState('');
  const [featuredImage, setFeaturedImage] = useState<{ id: string; url: string } | null>(null);
  const [status, setStatus] = useState<
    'draft' | 'pending' | 'published' | 'private' | 'scheduled' | 'archived'
  >('draft');
  const [visibility, setVisibility] = useState<'public' | 'members' | 'password'>('public');
  /** Only sent when the author types one; the stored hash never comes back. */
  const [postPassword, setPostPassword] = useState('');
  const [isSticky, setIsSticky] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(true);
  /** Embed override: '' follows the global setting, 'on' click-to-load, 'off' load straight away. */
  const [embedsClickToLoad, setEmbedsClickToLoad] = useState<'' | 'on' | 'off'>('');
  const [publishedAt, setPublishedAt] = useState('');
  const [parentId, setParentId] = useState<string>('');
  const [parentPages, setParentPages] = useState<Array<{ id: string; title: string }>>([]);
  const [contentBlocks, setContentBlocks] = useState<Array<Record<string, unknown>>>([]);
  const [customFields, setCustomFields] = useState<Record<string, unknown>>({});
  const [selectedTermIds, setSelectedTermIds] = useState<string[]>([]);
  const [categories, setCategories] = useState<TermOption[]>([]);
  const [tags, setTags] = useState<TermOption[]>([]);
  const [newCategory, setNewCategory] = useState('');
  const [termSearch, setTermSearch] = useState('');
  const [newTag, setNewTag] = useState('');
  const [termNote, setTermNote] = useState<string | null>(null);
  // Custom taxonomies (e.g. a plugin's course_topic) with their terms, offered on custom post types.
  const [customTaxonomies, setCustomTaxonomies] = useState<Array<{ slug: string; name: string; terms: TermOption[] }>>([]);
  const [revisions, setRevisions] = useState<PostRevision[]>([]);
  const [imageFieldTarget, setImageFieldTarget] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const editorRef = useRef<TipTapEditorHandle>(null);
  // The status this item had when it was opened, so the alt-text warning fires when it goes
  // live, not on every later edit of an already-published item.
  const loadedStatus = useRef<string>('draft');
  const altCheck = useMemo(
    () => publishAltCheck(contentBlocks, settings.requireAltText === true),
    [contentBlocks, settings.requireAltText],
  );
  const [locale, setLocale] = useState('en');

  // Closing or reloading the tab with unsaved changes asks first.
  const guard = useUnsavedGuard(
    JSON.stringify([title, slug, excerpt, seoTitle, seoDescription, ogImage, featuredImage?.id ?? null, status, visibility, isSticky, commentsOpen, embedsClickToLoad, publishedAt, parentId, contentBlocks, customFields, selectedTermIds, locale]),
    !loading,
  );

  // U7: the text is also kept in this browser until it is saved, so a lost sign-in, a lost connection or a reload
  // does not lose it. It is offered again when the post is opened.
  const localKey = draftKey(postType.slug, postId);
  const [keptDraft, setKeptDraft] = useState<LocalDraft | null>(null);
  /** Per-user server autosave offered on open (task 57); typing does not overwrite it until it is answered. */
  const [serverAutosave, setServerAutosave] = useState<ServerAutosave | null>(null);
  /** Why this scheduled post did not publish (task 60), from GET schedule-status. */
  const [scheduleFailure, setScheduleFailure] = useState<ScheduleFailure | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const draftChecked = useRef<string | null>(null);

  useEffect(() => {
    if (loading || loadError) return;
    if (draftChecked.current === localKey) return;
    draftChecked.current = localKey;
    const found = readDraft(localKey);
    if (found && draftDiffers(found, { title, slug, excerpt, seoTitle, seoDescription, contentBlocks, customFields, ogImage, featuredImage, termIds: selectedTermIds, parentId })) setKeptDraft(found);
    else if (found) dropDraft(localKey);
    // Only on opening: later edits must not bring the banner back.
  }, [loading, loadError, localKey]);

  // Keeping the browser copy: shortly after typing pauses, every few seconds during steady
  // writing (a pause-only timer loses everything since the last pause), and on the way out
  // of the tab. While a kept copy is being offered, typing must not overwrite it.
  const draftFields = { title, slug, excerpt, seoTitle, seoDescription, contentBlocks, customFields, ogImage, featuredImage, termIds: selectedTermIds, parentId };
  const latestDraft = useRef({ localKey, loading, offered: false, fields: draftFields });
  latestDraft.current = { localKey, loading, offered: keptDraft !== null, fields: draftFields };
  const lastKeptDraft = useRef('');
  const flushDraft = useCallback(() => {
    const now = latestDraft.current;
    if (now.loading || now.offered || !guard.isDirty()) return;
    const kept = JSON.stringify([now.localKey, now.fields]);
    if (kept === lastKeptDraft.current) return;
    if (keepDraft(now.localKey, { ...now.fields, savedAt: Date.now() })) lastKeptDraft.current = kept;
  }, [guard]);

  useEffect(() => {
    const timer = setTimeout(flushDraft, 800);
    return () => clearTimeout(timer);
  }, [flushDraft, title, slug, excerpt, seoTitle, seoDescription, contentBlocks, customFields, ogImage, featuredImage, selectedTermIds, parentId]);

  useEffect(() => {
    const timer = setInterval(flushDraft, 5_000);
    const onHide = () => { if (document.visibilityState === 'hidden') flushDraft(); };
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', flushDraft);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [flushDraft]);

  const restoreKeptDraft = () => {
    if (!keptDraft) return;
    setTitle(keptDraft.title);
    setSlug(keptDraft.slug);
    setExcerpt(keptDraft.excerpt);
    setSeoTitle(keptDraft.seoTitle);
    setSeoDescription(keptDraft.seoDescription);
    setContentBlocks(keptDraft.contentBlocks);
    setCustomFields(keptDraft.customFields);
    if (keptDraft.ogImage !== undefined) setOgImage(keptDraft.ogImage);
    if (keptDraft.featuredImage !== undefined) setFeaturedImage(keptDraft.featuredImage);
    if (keptDraft.termIds !== undefined) setSelectedTermIds(keptDraft.termIds);
    if (keptDraft.parentId !== undefined) setParentId(keptDraft.parentId);
    setEditorKey((k) => k + 1);
    setKeptDraft(null);
  };

  const discardKeptDraft = () => {
    dropDraft(localKey);
    lastKeptDraft.current = '';
    setKeptDraft(null);
  };

  // The version of the post this page was loaded from. The server refuses a save based on an older one.
  const baseUpdatedAt = useRef<string | undefined>(undefined);
  const conflict = useRef(false);

  // Adds a category or tag right in the editor (U13). A name that already exists is picked, not added twice.
  const addTerm = async (taxonomy: 'category' | 'post_tag', rawName: string) => {
    const name = rawName.trim();
    if (!name) return;
    const list = taxonomy === 'category' ? categories : tags;
    const existing = list.find((t) => t.name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      setSelectedTermIds((prev) => (prev.includes(existing.id) ? prev : [...prev, existing.id]));
      setTermNote(`"${existing.name}" already exists, so it was selected instead.`);
      return;
    }
    try {
      const res = await fetch(`/api/v1/taxonomies/${taxonomy}/terms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const json = (await res.json()) as { data?: { term?: TermOption }; error?: { message?: string } };
      const term = json.data?.term;
      if (!res.ok || !term) {
        setTermNote(res.status === 409 ? `"${name}" already exists.` : (json.error?.message ?? 'Could not add it. Try again.'));
        return;
      }
      (taxonomy === 'category' ? setCategories : setTags)((prev) => [...prev, term]);
      setSelectedTermIds((prev) => [...prev, term.id]);
      setTermNote(`Added "${term.name}".`);
    } catch {
      setTermNote('Could not add it. Check your connection and try again.');
    }
  };

  const loadPost = useCallback(async () => {
    try {
      const termsOf = (slug: string) => fetchAllItems<TermOption>(`/api/v1/taxonomies/${encodeURIComponent(slug)}/terms`, 500);
      const [cats, allTags] = await Promise.all([termsOf('category'), termsOf('post_tag')]);
      setCategories(cats);
      setTags(allTags);
      if (postType.slug !== 'post' && postType.slug !== 'page') {
        const taxRes = await fetch('/api/v1/taxonomies');
        if (taxRes.ok) {
          const taxJson = (await taxRes.json()) as { data?: { items: Array<{ slug: string; name: string }> } };
          const custom = (taxJson.data?.items ?? []).filter((t) => t.slug !== 'category' && t.slug !== 'post_tag');
          const withTerms = await Promise.all(
            custom.map(async (t) => ({ slug: t.slug, name: t.name, terms: await termsOf(t.slug) }))
          );
          setCustomTaxonomies(withTerms.filter((t) => t.terms.length > 0));
        }
      }
      if (postType.slug === 'page') {
        setParentPages((await fetchAllItems<{ id: string; title: string }>('/api/v1/content/page?summary=1')).filter((item) => item.id !== postId));
      }
    } catch {
      // Non-critical
    }

    if (!postId) return;
    guard.forget();
    setLoading(true);
    setError(null);
    setLoadError(null);
    try {
      const [postRes, revRes, autosaveRes, scheduleRes] = await Promise.all([
        fetch(`/api/v1/content/${postType.slug}/${postId}?context=edit`),
        fetch(`/api/v1/content/${postType.slug}/${postId}/revisions?limit=500`),
        fetch(`/api/v1/content/${postType.slug}/${postId}/autosave`),
        fetch(`/api/v1/content/${postType.slug}/${postId}/schedule-status`),
      ]);
      const postJson = (await postRes.json()) as {
        success: boolean;
        data?: {
          post: ContentPostItem & {
            seoTitle?: string | null;
            seoDescription?: string | null;
            terms?: TermOption[];
          };
        };
        error?: { message: string };
      };
      if (!postRes.ok || !postJson.success || !postJson.data) {
        throw new Error(postJson.error?.message ?? 'Failed to load post.');
      }

      const p = postJson.data.post as ContentPostItem & {
        seoTitle?: string | null;
        seoDescription?: string | null;
        parentId?: string | null;
        isSticky?: boolean;
        commentsOpen?: boolean;
        embedsClickToLoad?: boolean | null;
        publishedAt?: string | null;
        terms?: TermOption[];
        locale?: string;
        visibility?: 'public' | 'members' | 'password';
        ogImage?: string | null;
        canonicalUrl?: string | null;
        seoRobots?: string | null;
        featuredImageId?: string | null;
        featuredImageUrl?: string | null;
      };
      baseUpdatedAt.current = p.updatedAt;
      conflict.current = false;
      setTitle(p.title);
      setSlug(p.slug);
      setExcerpt(p.excerpt ?? '');
      setSeoTitle(p.seoTitle ?? '');
      setSeoDescription(p.seoDescription ?? '');
      setOgImage(p.ogImage ?? '');
      setCanonicalUrl(p.canonicalUrl ?? '');
      setSeoRobots(p.seoRobots ?? '');
      setFeaturedImage(p.featuredImageId ? { id: p.featuredImageId, url: p.featuredImageUrl ?? '' } : null);
      setVisibility(p.visibility === 'members' || p.visibility === 'password' ? p.visibility : 'public');
      setParentId(p.parentId ?? '');
      setIsSticky(Boolean(p.isSticky));
      setCommentsOpen(p.commentsOpen !== false);
      setEmbedsClickToLoad(p.embedsClickToLoad === null || p.embedsClickToLoad === undefined ? '' : p.embedsClickToLoad ? 'on' : 'off');
      setPublishedAt(isoToSiteInput(p.publishedAt, settings.timezone));
      loadedStatus.current = p.status === 'trash' ? 'draft' : p.status;
      setStatus(
        p.status === 'trash'
          ? 'draft'
          : (p.status as 'draft' | 'pending' | 'published' | 'private' | 'scheduled' | 'archived')
      );
      setContentBlocks(p.contentBlocks ?? []);
      setCustomFields(p.customFields ?? {});
      setSelectedTermIds((p.terms ?? []).map((t) => t.id));
      setLocale(p.locale ?? 'en');
      setEditorKey((k) => k + 1);

      if (autosaveRes.ok) {
        const autosaveJson = (await autosaveRes.json().catch(() => null)) as { data?: { autosave?: ServerAutosave | null } } | null;
        const found = autosaveJson?.data?.autosave ?? null;
        // Offer it only when it holds different text than the post just loaded.
        setServerAutosave(found && autosaveDiffers(found, {
          title: p.title, excerpt: p.excerpt ?? '', seoTitle: p.seoTitle ?? '', seoDescription: p.seoDescription ?? '',
          contentBlocks: p.contentBlocks ?? [], customFields: p.customFields ?? {},
          termIds: (p.terms ?? []).map((t) => t.id),
        }) ? found : null);
      }
      if (scheduleRes.ok) {
        const scheduleJson = (await scheduleRes.json().catch(() => null)) as { data?: { failure?: ScheduleFailure | null } } | null;
        setScheduleFailure(scheduleJson?.data?.failure ?? null);
      }
      if (revRes.ok) {
        const revJson = (await revRes.json()) as {
          success: boolean;
          data?: { items: PostRevision[] };
        };
        if (revJson.success && revJson.data) {
          setRevisions(revJson.data.items);
        }
      }
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Unable to load post.'));
    } finally {
      setLoading(false);
    }
  }, [postId, postType.slug, guard]);

  useEffect(() => {
    void loadPost();
  }, [loadPost]);

  // 30-second server autosave for existing posts, every status (task 57).
  // It writes only this person's recovery copy (PUT /autosave): the post,
  // its slug and its revisions are untouched until Save. While a recovery
  // offer is waiting for an answer, typing must not overwrite that copy.
  const autosaveState = useRef<{ title: string; slug: string; excerpt: string; seoTitle: string; seoDescription: string; featuredImage: unknown; parentId: string | null; contentBlocks: Record<string, unknown>[]; customFields: Record<string, unknown>; selectedTermIds: string[]; locale: string; snapshot: string; offerPending: boolean }>({ title, slug, excerpt, seoTitle, seoDescription, featuredImage: null, parentId: null, contentBlocks, customFields, selectedTermIds, locale: '', snapshot: '', offerPending: false });
  autosaveState.current = {
    ...autosaveState.current,
    title, slug, excerpt, seoTitle, seoDescription, featuredImage, parentId, contentBlocks, customFields, selectedTermIds, locale,
    offerPending: serverAutosave !== null,
    snapshot: JSON.stringify([title, slug, excerpt, seoTitle, seoDescription, ogImage, featuredImage?.id ?? null, status, visibility, isSticky, commentsOpen, embedsClickToLoad, publishedAt, parentId, contentBlocks, customFields, selectedTermIds, locale]),
  };
  useEffect(() => {
    if (!isEditing) return;
    const timer = setInterval(async () => {
      if (!guard.isDirty() || conflict.current || autosaveState.current.offerPending) return;
      const now = autosaveState.current;
      try {
        const res = await fetch(`/api/v1/content/${postType.slug}/${postId}/autosave`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(autosavePayload({
            title: now.title, excerpt: now.excerpt, seoTitle: now.seoTitle, seoDescription: now.seoDescription,
            contentBlocks: now.contentBlocks, customFields: now.customFields, termIds: now.selectedTermIds,
          }, baseUpdatedAt.current)),
        });
        if (res.ok) setSavedMessage(`Autosaved at ${new Date().toLocaleTimeString()} (recovery copy; press Save to keep it)`);
      } catch {
        // Silent background autosave; the browser copy still guards the text.
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [isEditing, postId, postType.slug, guard]);

  const restoreServerAutosave = () => {
    if (!serverAutosave) return;
    if (serverAutosave.title !== undefined) setTitle(serverAutosave.title);
    setExcerpt(serverAutosave.excerpt ?? '');
    setSeoTitle(serverAutosave.seoTitle ?? '');
    setSeoDescription(serverAutosave.seoDescription ?? '');
    if (serverAutosave.contentBlocks) setContentBlocks(serverAutosave.contentBlocks);
    if (serverAutosave.customFields) setCustomFields(serverAutosave.customFields);
    if (serverAutosave.termIds) setSelectedTermIds(serverAutosave.termIds);
    setEditorKey((k) => k + 1);
    setServerAutosave(null);
    setSavedMessage('Autosaved text is back in the editor. Press Save to keep it.');
  };

  const discardServerAutosave = () => {
    setServerAutosave(null);
    if (postId) void fetch(`/api/v1/content/${postType.slug}/${postId}/autosave`, { method: 'DELETE' }).catch(() => undefined);
  };

  const handleSave = async (e: FormEvent, publishNow = false): Promise<boolean> => {
    e.preventDefault();
    // "Publish" saves with the status Published, whatever the drop-down says.
    const saveStatus = publishNow ? 'published' : status;
    // Images with no description: warn before going live, but never block unless the site
    // owner turned on "require a description for every image" in Settings.
    const goingLive =
      (saveStatus === 'published' || saveStatus === 'scheduled' || saveStatus === 'private') &&
      loadedStatus.current !== saveStatus;
    if (goingLive && altCheck.missing.length > 0) {
      const list = altCheck.missing.map((m) => `• ${m.label}`).join('\n');
      if (altCheck.blocking) {
        setError(
          `This site requires a description for every image before publishing. Still missing:\n${list}\nDescribe each image or mark it decorative, then publish again.`,
        );
        return false;
      }
      const goAhead = await confirmDialog({
        title: 'Some images have no description',
        message: `People using a screen reader will not know what these images show:\n${list}\nYou can publish now and add descriptions later, or cancel and fix them first (the list beside the editor jumps to each one).`,
        confirmText: 'Publish anyway',
        cancelText: 'Fix them first',
      });
      if (!goAhead) return false;
    }
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    let failCode: string | undefined;
    let failStatus: number | undefined;
    setSignedOut(false);

    try {
      const url = isEditing
        ? `/api/v1/content/${postType.slug}/${postId}`
        : `/api/v1/content/${postType.slug}`;
      const method = isEditing ? 'PATCH' : 'POST';

      const send = (overwrite: boolean) => fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(isEditing && !overwrite ? { baseUpdatedAt: baseUpdatedAt.current } : {}),
          title,
          slug: slug.trim() || undefined,
          excerpt: excerpt.trim() || (isEditing ? null : undefined),
          seoTitle: seoTitle.trim() || (isEditing ? null : undefined),
          seoDescription: seoDescription.trim() || (isEditing ? null : undefined),
          ogImage: ogImage.trim() || null,
          canonicalUrl: canonicalUrl.trim() || null,
          seoRobots: seoRobots || null,
          featuredImageId: featuredImage?.id ?? null,
          parentId: parentId || null,
          isSticky,
          commentsOpen,
          embedsClickToLoad: embedsClickToLoad === '' ? null : embedsClickToLoad === 'on',
          // Typed in the site's time zone (Settings), stored in UTC.
          publishedAt:
            saveStatus === 'scheduled' && publishedAt
              ? siteInputToIso(publishedAt, settings.timezone) ?? undefined
              : undefined,
          status: saveStatus,
          visibility,
          ...(visibility === 'password' && postPassword ? { password: postPassword } : {}),
          contentBlocks,
          customFields,
          termIds: selectedTermIds,
          locale,
        }),
      });

      type SaveResult = { success: boolean; data?: { post: ContentPostItem }; error?: { code?: string; message: string } };
      let res = await send(false);
      let json = (await res.json()) as SaveResult;
      if (json.error?.code === 'POST_CONFLICT') {
        const overwrite = await confirmDialog({
          title: 'Someone else changed this',
          message: 'It was saved somewhere else after you opened it. If you overwrite it, their changes are replaced by yours. If you cancel, your text stays here so you can copy it before reloading.',
          confirmText: 'Overwrite',
          danger: true,
        });
        if (!overwrite) throw new Error(json.error.message);
        res = await send(true);
        json = (await res.json()) as SaveResult;
      }

      if (!res.ok || !json.success || !json.data) {
        failCode = json.error?.code;
        failStatus = res.status;
        throw new Error(json.error?.message ?? 'Failed to save.');
      }

      const savedText = saveStatus === 'published' && (publishNow || !isEditing) ? 'Published.' : saveStatus === 'scheduled' ? 'Saved. It will go live at the date you chose.' : 'Saved successfully.';
      loadedStatus.current = saveStatus;
      setSavedMessage(savedText);
      if (publishNow) setStatus('published');
      // Saved: leaving the page afterwards must not ask about unsaved changes.
      guard.markSaved();
      dropDraft(localKey);
      lastKeptDraft.current = '';
      if (!isEditing) {
        // Stay on the new item (U10): open it in the editor with the same message.
        const newId = json.data.post?.id;
        if (newId && onCreated) {
          try { sessionStorage.setItem('mayo:saved-message', savedText); } catch { /* storage may be blocked */ }
          onCreated(newId);
        } else {
          onBack();
        }
      } else {
        await loadPost();
      }
      return true;
    } catch (err) {
      // Keep the browser copy now, not at the next pause: the session may already be gone.
      flushDraft();
      const problem = classifySaveProblem(err, failCode, failStatus);
      setSignedOut(problem === 'signed-out');
      setError(saveProblemMessage(problem, plainErrorMessage(err, 'Save failed.')));
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Saves the page, then opens the visual editor full screen in a new tab. */
  const openVisualEditor = async () => {
    if (!isEditing) {
      await alertDialog({ title: 'Save the page first', message: 'The visual editor works on a saved page. Click Save, then open the visual editor.' });
      return;
    }
    const ok = await confirmDialog({
      title: 'Open the visual editor?',
      message: 'It opens full screen in a new tab. Your changes here are saved first. When you save the design, this page updates by itself.',
      confirmText: 'Open visual editor',
    });
    if (!ok) return;
    // Open the tab right away (popup blockers), then save and point it at the editor.
    const tab = window.open('', '_blank');
    const saved = await handleSave({ preventDefault() {} } as FormEvent);
    if (!saved) {
      tab?.close();
      return;
    }
    const url = `/admin/visual/${encodeURIComponent(postType.slug)}/${encodeURIComponent(postId!)}`;
    if (tab) tab.location.href = url;
    else window.location.href = url;
  };

  // Reload when the visual editor tab saves a design for this page.
  useEffect(() => {
    if (!isEditing || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(DESIGN_CHANNEL);
    channel.onmessage = (e: MessageEvent<{ postType?: string; postId?: string }>) => {
      if (e.data?.postType === postType.slug && e.data?.postId === postId) {
        void loadPost().then(() => setSavedMessage('Visual design saved in the other tab and loaded here.'));
      }
    };
    return () => channel.close();
  }, [isEditing, postType.slug, postId, loadPost]);

  const handleRestore = async (revisionId: string) => {
    if (!postId) return;
    if (guard.isDirty()) {
      const ok = await confirmDialog({
        title: 'Restore this version?',
        message: 'You have changes that are not saved. Restoring an earlier version replaces them.',
        confirmText: 'Restore and lose my changes',
        danger: true,
      });
      if (!ok) return;
    }
    setError(null);
    setSavedMessage(null);
    try {
      const res = await fetch(`/api/v1/content/${postType.slug}/${postId}/revisions/${revisionId}/restore`, { method: 'POST' });
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) throw new Error(json?.error?.message ?? 'This version could not be restored.');
      await loadPost();
      setSavedMessage('Earlier version restored. The version before it is kept in the revisions.');
    } catch (err) {
      setError(plainErrorMessage(err, 'This version could not be restored.'));
    }
    window.scrollTo({ top: 0 });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading editor...
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-4" role="alert">
        <p className="text-slate-100 font-semibold">This {postType.singularName.toLowerCase()} cannot be opened.</p>
        <p className="text-sm text-slate-300">{loadError}</p>
        <button type="button" onClick={onBack} className="px-4 py-2 rounded text-sm font-semibold text-white" style={brandStyle(settings.adminColor)}>
          Back to the list
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSave(e)} className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="p-2 rounded border border-slate-800 text-slate-300 hover:text-slate-50 hover:bg-slate-800"
            aria-label="Back to list"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-xl font-bold text-slate-100">
              {isEditing ? `Edit ${postType.singularName}` : `New ${postType.singularName}`}
            </h1>
            <p className="text-xs text-slate-400">Type / to add a block. Ctrl+K adds a link.</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isEditing && slug && status === 'published' && (
            <a
              href={postType.slug === 'page' ? `/${slug}` : `/${postType.slug}/${slug}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800"
              title="View live page"
            >
              <Eye className="w-4 h-4 text-emerald-400" /> View
            </a>
          )}
          <select
            aria-label="Publication status"
            value={status}
            onChange={(e) =>
              {
              if (e.target.value === 'scheduled' && !publishedAt) setPublishedAt(tomorrowSiteInput(settings.timezone));
              setStatus(
                e.target.value as
                  | 'draft'
                  | 'pending'
                  | 'published'
                  | 'private'
                  | 'scheduled'
                  | 'archived'
              );
              }
            }
            className="px-3 py-2 rounded bg-slate-900 border border-slate-700 text-slate-100 text-sm"
          >
            <option value="draft">Draft</option>
            <option value="pending">Pending Review</option>
            {(canPublish || status === 'published') && <option value="published">Published</option>}
            {(canPublish || status === 'private') && <option value="private">Private</option>}
            {(canPublish || status === 'scheduled') && <option value="scheduled">Scheduled</option>}
            <option value="archived">Archived</option>
          </select>

          <button
            type="button"
            onClick={() => void openVisualEditor()}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50"
            title="Design this page visually (drag and drop), full screen in a new tab"
          >
            <Palette className="w-4 h-4" aria-hidden="true" /> Visual editor
          </button>

          {isEditing && (
            <BusyButton
              type="button"
              onClick={() => {
                // Open the tab synchronously (popup blockers), then point it at the signed link.
                const tab = window.open('', '_blank');
                return fetch(`/api/v1/content/${postType.slug}/${postId}/preview-link`, { method: 'POST' })
                  .then(async (res) => {
                    const json = (await res.json()) as { data?: { url: string }; error?: { message: string } };
                    if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Could not create a preview link.');
                    if (tab) tab.location.href = json.data.url;
                  })
                  .catch((err: unknown) => {
                    tab?.close();
                    setError(plainErrorMessage(err, 'Could not create a preview link.'));
                  });
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700"
              title="Preview the saved version on your site (link valid for 1 hour)"
            >
              <Eye className="w-4 h-4" aria-hidden="true" /> Preview
            </BusyButton>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(settings.adminColor)}
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>{saving ? 'Saving...' : status === 'draft' || status === 'pending' ? 'Save draft' : 'Save'}</span>
          </button>
          {canPublish && (status === 'draft' || status === 'pending') && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave({ preventDefault() {} } as FormEvent, true)}
              className="inline-flex items-center gap-2 px-5 py-2 rounded text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50"
              title="Make it live on your site now"
            >
              Publish
            </button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm whitespace-pre-line">
          {error}
          {signedOut && (
            <>
              {' '}
              <a href="/admin/login" target="_blank" rel="noopener noreferrer" className="underline font-medium">Sign in (opens in a new tab)</a>
            </>
          )}
        </div>
      )}

      {keptDraft && (
        <div role="status" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm flex flex-wrap items-center gap-3">
          <span>We kept text you had not saved ({adminDateTime(keptDraft.savedAt)}). Do you want it back?</span>
          <button type="button" onClick={restoreKeptDraft} className="underline font-medium">Get my text back</button>
          <button type="button" onClick={discardKeptDraft} className="underline">No, throw it away</button>
        </div>
      )}

      {serverAutosave && (
        <div role="status" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm flex flex-wrap items-center gap-3">
          <span>{autosaveBanner(serverAutosave)}</span>
          <button type="button" onClick={restoreServerAutosave} className="underline font-medium">Get my autosaved text back</button>
          <button type="button" onClick={discardServerAutosave} className="underline">No, throw it away</button>
        </div>
      )}

      {savedMessage && (
        <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
          {savedMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-5">
          <div className="rounded-3xl glass p-5 space-y-4">
            <div>
              <label htmlFor="post-editor-title" className="block text-xs font-medium text-slate-300 mb-1">Title</label>
              <input id="post-editor-title"
                type="text"
                required
                autoFocus={!postId}
                value={title}
                maxLength={250}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  // Enter goes on to the text, as in any writing program.
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  editorRef.current?.jumpToBlock(0);
                }}
                placeholder="Enter post title..."
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-base font-semibold"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Content Blocks
              </label>
              <TipTapEditor
                key={editorKey}
                ref={editorRef}
                initialBlocks={contentBlocks}
                settings={settings}
                onChange={setContentBlocks}
              />
            </div>
          </div>
        </div>

        {/* Sidebar Meta + Custom Fields + Revisions */}
        <div className="space-y-5">
          <ScheduleFailurePanel
            failure={scheduleFailure}
            onRetry={() => {
              if (!postId) return;
              void fetch(`/api/v1/content/${postType.slug}/${postId}/schedule-retry`, { method: 'POST' })
                .then((res) => { if (res.ok) setScheduleFailure(null); })
                .catch(() => { /* the panel stays, so the author can try again */ });
            }}
          />
          <MissingAltPanel
            missing={altCheck.missing}
            blocking={altCheck.blocking}
            onJump={(blockIndex) => editorRef.current?.jumpToBlock(blockIndex)}
          />
          <div className="rounded-3xl glass p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-100">Publishing Details</h2>
            <div>
              <label htmlFor="post-editor-url-slug" className="block text-xs font-medium text-slate-300 mb-1">URL Slug</label>
              <input id="post-editor-url-slug"
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="auto-generated-from-title"
                className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 font-mono text-xs"
              />
            </div>
            {postType.slug === 'post' && (
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isSticky}
                  onChange={(e) => setIsSticky(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-950"
                />
                <span>Stick to the top of the blog</span>
              </label>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={commentsOpen}
                onChange={(e) => setCommentsOpen(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950"
              />
              <span>{postType.slug === 'page' ? 'Allow comments (if the theme shows them on pages)' : 'Allow comments'}</span>
            </label>
            <div>
              <label htmlFor="post-editor-embeds" className="block text-xs font-medium text-slate-300 mb-1">
                Embeds (videos, maps)
              </label>
              <select
                id="post-editor-embeds"
                value={embedsClickToLoad}
                onChange={(e) => setEmbedsClickToLoad(e.target.value === 'on' || e.target.value === 'off' ? e.target.value : '')}
                className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              >
                <option value="">Site setting (click to load by default)</option>
                <option value="on">Load only after a click</option>
                <option value="off">Load straight away</option>
              </select>
            </div>
            <div>
              <label htmlFor="post-editor-visibility" className="block text-xs font-medium text-slate-300 mb-1">
                Visibility
              </label>
              <select
                id="post-editor-visibility"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value === 'members' || e.target.value === 'password' ? e.target.value : 'public')}
                className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              >
                <option value="public">Public (everyone)</option>
                <option value="members">Members only (signed-in users)</option>
                <option value="password">Password protected</option>
              </select>
              {visibility === 'password' && (
                <input
                  type="password"
                  aria-label="Post password"
                  autoComplete="new-password"
                  minLength={4}
                  placeholder="Set or change the password (leave empty to keep it)"
                  value={postPassword}
                  onChange={(e) => setPostPassword(e.target.value)}
                  className="mt-2 w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
                />
              )}
            </div>
            {status === 'scheduled' && (
              <div>
                <label htmlFor="post-editor-publish-at-utc-local" className="block text-xs font-medium text-slate-300 mb-1">
                  Publish at (site time zone{settings.timezone ? `: ${settings.timezone}` : ''})
                </label>
                <input id="post-editor-publish-at-utc-local"
                  type="datetime-local"
                  value={publishedAt}
                  onChange={(e) => setPublishedAt(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
                />
              </div>
            )}
            {postType.slug === 'page' && (
              <div>
                <label htmlFor="post-editor-parent-page" className="block text-xs font-medium text-slate-300 mb-1">
                  Parent Page
                </label>
                <select id="post-editor-parent-page"
                  aria-label="Parent page"
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
                >
                  <option value="">(no parent)</option>
                  {parentId && !parentPages.some((pg) => pg.id === parentId) && <option value={parentId}>The parent page (not published)</option>}
                  {parentPages.map((pg) => (
                    <option key={pg.id} value={pg.id}>
                      {pg.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {postType.supportsExcerpt && (
              <div>
                <label htmlFor="post-editor-excerpt" className="block text-xs font-medium text-slate-300 mb-1">Excerpt</label>
                <textarea id="post-editor-excerpt"
                  rows={2}
                  value={excerpt}
                  onChange={(e) => setExcerpt(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
                />
              </div>
            )}
            <div>
              <label htmlFor="post-editor-seo-title" className="block text-xs font-medium text-slate-300 mb-1">SEO Title</label>
              <input id="post-editor-seo-title"
                type="text"
                value={seoTitle}
                onChange={(e) => setSeoTitle(e.target.value)}
                placeholder="Optional custom <title>"
                className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              />
            </div>
            <div>
              <label htmlFor="post-editor-seo-meta-description" className="block text-xs font-medium text-slate-300 mb-1">
                SEO Meta Description
              </label>
              <textarea id="post-editor-seo-meta-description"
                rows={2}
                value={seoDescription}
                onChange={(e) => setSeoDescription(e.target.value)}
                placeholder="Optional meta description"
                className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              />
            </div>
            <div>
              <label htmlFor="post-editor-og-image" className="block text-xs font-medium text-slate-300 mb-1">
                Social Share Image (OG Image)
              </label>
              <div className="flex items-center gap-2 mb-1.5">
                <button
                  type="button"
                  onClick={() => setImageFieldTarget('__ogImage')}
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
                >
                  Choose share image
                </button>
                {ogImage && (
                  <button
                    type="button"
                    onClick={() => setOgImage('')}
                    className="px-2 py-1 rounded text-xs text-slate-400 hover:text-slate-100"
                  >
                    Clear
                  </button>
                )}
              </div>
              <input
                id="post-editor-og-image"
                type="text"
                value={ogImage}
                onChange={(e) => setOgImage(e.target.value)}
                placeholder="Optional URL (overrides featured image)"
                className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              />
            </div>
            <div>
              <label htmlFor="post-editor-canonical-url" className="block text-xs font-medium text-slate-300 mb-1">Canonical address (optional)</label>
              <input id="post-editor-canonical-url"
                type="text"
                value={canonicalUrl}
                onChange={(e) => setCanonicalUrl(e.target.value)}
                placeholder="Leave empty to use this page's own address"
                className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              />
            </div>
            <div>
              <label htmlFor="post-editor-seo-robots" className="block text-xs font-medium text-slate-300 mb-1">Search engines</label>
              <select id="post-editor-seo-robots"
                value={seoRobots}
                onChange={(e) => setSeoRobots(e.target.value)}
                className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              >
                <option value="">Normal (follow site setting)</option>
                <option value="noindex">Hide from search results (noindex)</option>
                <option value="noindex, follow">Hide, but follow links</option>
                <option value="noindex, nofollow">Hide and do not follow links</option>
                <option value="nofollow">Do not follow links</option>
              </select>
            </div>
            <SeoGuidancePanel
              title={title}
              seoTitle={seoTitle}
              seoDescription={seoDescription}
              excerpt={excerpt}
              slug={slug}
              contentBlocks={contentBlocks}
            />
          </div>

          <div className="rounded-3xl glass p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-100">Featured image</h2>
            {featuredImage?.url && (
              <img src={featuredImage.url} alt="" className="w-full max-h-40 object-cover rounded-xl border border-slate-800" />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setImageFieldTarget('__featured')}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
              >
                {featuredImage ? 'Change image' : 'Choose image'}
              </button>
              {featuredImage && (
                <button type="button" onClick={() => setFeaturedImage(null)} className="px-2 py-1 rounded text-xs text-slate-400 hover:text-slate-100">
                  Remove
                </button>
              )}
            </div>
            <p className="text-xs text-slate-500">Shown above the post, in lists and when it is shared.</p>
          </div>

          {postType.slug === 'post' && (
            <div className="rounded-3xl glass p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">Categories & Tags</h2>
              {categories.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-slate-400">Categories</p>
                  {categories.length + tags.length > 12 && (
                    <input type="search" value={termSearch} onChange={(e) => setTermSearch(e.target.value)}
                      placeholder="Search categories and tags" aria-label="Search categories and tags"
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100" />
                  )}
                  <div className="space-y-1 max-h-48 overflow-y-auto">
                    {flattenTerms(filterTerms(categories, termSearch).concat(
                      categories.filter((c) => selectedTermIds.includes(c.id) && !filterTerms(categories, termSearch).includes(c))
                    )).map(({ term: cat, depth }) => (
                      <label key={cat.id} className="min-h-6 flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedTermIds.includes(cat.id)}
                          onChange={(e) =>
                            setSelectedTermIds((prev) =>
                              e.target.checked
                                ? [...prev, cat.id]
                                : prev.filter((id) => id !== cat.id)
                            )
                          }
                        />
                        <span style={{ paddingLeft: `${depth * 14}px` }}>{depth > 0 ? '↳ ' : ''}{cat.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void addTerm('category', newCategory).then(() => setNewCategory(''));
                    }
                  }}
                  placeholder="New category"
                  aria-label="New category name"
                  className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                />
                <BusyButton
                  type="button"
                  onClick={() => addTerm('category', newCategory).then(() => setNewCategory(''))}
                  className="px-2 py-1 rounded-lg text-xs border border-slate-700 text-slate-200 hover:bg-slate-800"
                >
                  Add
                </BusyButton>
              </div>
              <div className="space-y-1.5 pt-2 border-t border-slate-800">
                  <p className="text-xs font-medium text-slate-400">Tags</p>
                  {tags.length === 0 && <p className="text-xs text-slate-500">No tags yet. Type one below to add it.</p>}
                  <div className="flex flex-wrap gap-2">
                    {filterTerms(tags, termSearch).concat(tags.filter((t) => selectedTermIds.includes(t.id) && !filterTerms(tags, termSearch).includes(t))).map((tag) => {
                      const active = selectedTermIds.includes(tag.id);
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() =>
                            setSelectedTermIds((prev) =>
                              active ? prev.filter((id) => id !== tag.id) : [...prev, tag.id]
                            )
                          }
                          className={`px-2 py-0.5 rounded-full text-[11px] border transition ${
                            active
                              ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                              : 'bg-slate-950 border-slate-700 text-slate-400'
                          }`}
                        >
                          #{tag.name}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newTag}
                      onChange={(e) => setNewTag(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void addTerm('post_tag', newTag).then(() => setNewTag(''));
                        }
                      }}
                      placeholder="New tag"
                      aria-label="New tag name"
                      className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100"
                    />
                    <BusyButton
                      type="button"
                      onClick={() => addTerm('post_tag', newTag).then(() => setNewTag(''))}
                      className="px-2 py-1 rounded-lg text-xs border border-slate-700 text-slate-200 hover:bg-slate-800"
                    >
                      Add
                    </BusyButton>
                  </div>
                </div>
              {termNote && <p role="status" className="text-xs text-slate-400">{termNote}</p>}
            </div>
          )}

          {customTaxonomies.map((tax) => (
            <div key={tax.slug} className="rounded-3xl glass p-5 space-y-2">
              <h2 className="text-sm font-semibold text-slate-100">{tax.name}</h2>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {flattenTerms(tax.terms).map(({ term, depth }) => (
                  <label key={term.id} className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedTermIds.includes(term.id)}
                      onChange={(e) =>
                        setSelectedTermIds((prev) => (e.target.checked ? [...prev, term.id] : prev.filter((id) => id !== term.id)))
                      }
                    />
                    <span style={{ paddingLeft: `${depth * 14}px` }}>{depth > 0 ? '↳ ' : ''}{term.name}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}

          {postType.fields.length > 0 && (
            <div className="rounded-3xl glass p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">Custom Fields</h2>
              {postType.fields.map((field) => {
                const grouped = ['multiselect', 'relation', 'repeater'].includes(field.fieldType);
                const Label = grouped ? 'p' : 'label';
                return (
                  <div key={field.id}>
                    <Label {...(grouped ? { id: `cf-${field.fieldKey}-label` } : { htmlFor: `cf-${field.fieldKey}` })} className="block text-xs font-medium text-slate-300 mb-1">
                      {field.fieldLabel} {field.isRequired && <span className="text-red-400">*</span>}
                    </Label>
                    <CustomFieldInput
                      field={field}
                      value={customFields[field.fieldKey]}
                      onChange={(v) => setCustomFields((prev) => ({ ...prev, [field.fieldKey]: v }))}
                      onBrowseMedia={() => setImageFieldTarget(field.fieldKey)}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {isEditing && postId && (
            <EditorialPanel
              postTypeSlug={postType.slug}
              postId={postId}
              timezone={settings.timezone}
              current={{ title, excerpt, seoTitle, seoDescription, contentBlocks }}
            />
          )}

          <LanguageCard
            postTypeSlug={postType.slug}
            postId={postId}
            locale={locale}
            onLocaleChange={setLocale}
            source={{ title, slug, excerpt, contentBlocks }}
          />

          {isEditing && (
            <div className="rounded-3xl glass p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <History className="w-4 h-4 text-blue-400" /> Revision History ({revisions.length})
              </h2>
              {revisions.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Revisions are archived automatically when editing a published post.
                </p>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {revisions.map((rev) => (
                    <div
                      key={rev.id}
                      className="p-2.5 rounded border border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-200 truncate">{rev.title}</p>
                        <p className="text-[11px] text-slate-400">
                          {formatSiteDateTime(rev.createdAt, settings)}
                        </p>
                      </div>
                      <BusyButton
                        type="button"
                        onClick={() => handleRestore(rev.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 shrink-0"
                      >
                        <RotateCcw className="w-3 h-3" /> Restore
                      </BusyButton>
                    </div>
                  ))}
                </div>
              )}
              {postId && (
                <RevisionCompare
                  postTypeSlug={postType.slug}
                  postId={postId}
                  revisions={revisions}
                  formatDate={(iso) => formatSiteDateTime(iso, settings)}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <MediaLibraryModal
        open={imageFieldTarget !== null}
        settings={settings}
        onClose={() => setImageFieldTarget(null)}
        onSelect={(asset) => {
          const fieldType = postType.fields.find((f) => f.fieldKey === imageFieldTarget)?.fieldType;
          if ((imageFieldTarget === '__featured' || imageFieldTarget === '__ogImage' || fieldType === 'image') && !asset.mimeType.startsWith('image/')) {
            setError('That file is not a picture, so it cannot be used here. Choose a picture instead.');
            setImageFieldTarget(null);
            return;
          }
          if (imageFieldTarget === '__featured') {
            setFeaturedImage({ id: asset.id, url: asset.variants.large ?? asset.url });
            setImageFieldTarget(null);
          } else if (imageFieldTarget === '__ogImage') {
            setOgImage(asset.variants.large ?? asset.url);
            setImageFieldTarget(null);
          } else if (imageFieldTarget) {
            // media fields store the asset id; image fields store a URL.
            const isMedia = postType.fields.find((f) => f.fieldKey === imageFieldTarget)?.fieldType === 'media';
            setCustomFields((prev) => ({
              ...prev,
              [imageFieldTarget]: isMedia ? asset.id : (asset.variants.large ?? asset.url),
            }));
          }
        }}
      />
    </form>
  );
}
