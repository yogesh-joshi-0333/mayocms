// Helpers for the Cadence theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Cadence's own accent and the episode parts (components/episode.ts). Themes may import only
// `mayocms/theme`, `astro` and relative files.
import { accentTokensFor, type Viewer } from './shared/kit';
import { getPost, type ThemePost } from 'mayocms/theme';
import { audioOf, listenLinksOf, toAudio, toFacts, withoutEpisodeParts, type Audio, type EpisodeFacts, type ListenLink } from './episode';

export * from './shared/kit';
export { audioOf, listenLinksOf, toAudio, toFacts, withoutEpisodeParts, type Audio, type EpisodeFacts, type ListenLink };

/** Cadence's own accent (a warm red), used while the site keeps Mayo's out-of-the-box primary colour. */
const RED = '#b3261e';

/**
 * Accent custom properties, checked against Cadence's surface colours (#efe9e4 light, #241d1b dark: the
 * hero band and the player card). They are the harder case, so the accent also passes on the page
 * backgrounds (#faf7f4, #161211).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, RED, { light: '#efe9e4', dark: '#241d1b' });
}

/** The "Listen on" links of the published `subscribe` page (https links only), or none. */
export async function getListenLinks(viewer?: Viewer): Promise<ListenLink[]> {
  const page: ThemePost | null = await getPost('page', 'subscribe', viewer);
  return page && !page.locked ? listenLinksOf(page.blocks) : [];
}
