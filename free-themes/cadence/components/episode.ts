// Reads an episode of a podcast (Cadence) from a normal post. No imports, so tests/unit/free-themes.test.ts
// can check it without a build.
//
//   audio      the first link (in a paragraph) or button block that points to an audio file of this
//              site: an address that starts with /uploads/ and ends in .mp3, .m4a or .mp4. Anything else
//              (another site, a script, a data: address) is never played. The post's `audio` custom
//              field (same rule) wins when it is set.
//   facts      paragraphs that hold only `Label: value`: Episode (or Ep, No), Season, Duration (or
//              Length, Runtime). They are shown beside the player and left out of the text.
//   withoutEpisodeParts()  the blocks without the audio link line and the fact lines.

export interface Audio {
  src: string;
  type: 'audio/mpeg' | 'audio/mp4';
}

export interface EpisodeFacts {
  episode: string | null;
  season: string | null;
  duration: string | null;
}

interface Node {
  type?: unknown;
  text?: unknown;
  content?: unknown;
  marks?: unknown;
  attrs?: unknown;
}

const AUDIO_PATH = /^\/uploads\/[A-Za-z0-9._\-/]+\.(mp3|m4a|mp4)$/iu;
const FACT = /^\s*(episode|ep|no|season|duration|length|runtime)\s*[:：]\s*(.{1,40}?)\s*$/iu;
const MAX_FACT = 40;

const isNode = (v: unknown): v is Node => !!v && typeof v === 'object';

function textOf(node: Node): string {
  let out = '';
  const walk = (n: Node) => {
    if (typeof n.text === 'string') out += n.text;
    if (n.type === 'hardBreak') out += ' ';
    if (Array.isArray(n.content)) for (const c of n.content) if (isNode(c)) walk(c);
  };
  walk(node);
  return out.replace(/\s+/g, ' ').trim();
}

/** The audio of an address, or null unless it is a path in this site's /uploads/ ending in .mp3, .m4a or .mp4. */
export function toAudio(href: unknown): Audio | null {
  if (typeof href !== 'string') return null;
  const path = href.trim().split(/[?#]/u)[0] ?? '';
  if (!AUDIO_PATH.test(path) || path.includes('..') || path.includes('//')) return null;
  return { src: path, type: /\.mp3$/iu.test(path) ? 'audio/mpeg' : 'audio/mp4' };
}

/** Link addresses inside a node (link marks). */
function linkHrefs(node: Node, out: string[] = []): string[] {
  if (Array.isArray(node.marks)) {
    for (const m of node.marks) if (isNode(m) && m.type === 'link' && isNode(m.attrs) && typeof m.attrs.href === 'string') out.push(m.attrs.href);
  }
  if (Array.isArray(node.content)) for (const c of node.content) if (isNode(c)) linkHrefs(c, out);
  return out;
}

/** The address a top-level block offers as audio, or null. */
function audioOfBlock(block: Node): Audio | null {
  if (block.type === 'button') return toAudio(isNode(block.attrs) ? block.attrs.url : null);
  if (block.type !== 'paragraph') return null;
  for (const href of linkHrefs(block)) {
    const audio = toAudio(href);
    if (audio) return audio;
  }
  return null;
}

/** True for a block that is only the audio: a button, or a paragraph whose whole text is the link. */
function isAudioLine(block: Node): boolean {
  if (block.type === 'button') return true;
  const linked = linkedText(block);
  return linked.length > 0 && linked === textOf(block);
}

/** The text that carries a link mark whose address is audio. */
function linkedText(node: Node): string {
  let out = '';
  const walk = (n: Node) => {
    const isAudioLink = Array.isArray(n.marks) && n.marks.some((m) => isNode(m) && m.type === 'link' && isNode(m.attrs) && toAudio(m.attrs.href));
    if (isAudioLink && typeof n.text === 'string') out += n.text;
    if (Array.isArray(n.content)) for (const c of n.content) if (isNode(c)) walk(c);
  };
  walk(node);
  return out.replace(/\s+/g, ' ').trim();
}

/** The audio of an episode: the `audio` field, else the first audio link or button of the blocks. */
export function audioOf(blocks: unknown, field?: unknown): Audio | null {
  const fromField = toAudio(field);
  if (fromField) return fromField;
  if (!Array.isArray(blocks)) return null;
  for (const block of blocks) {
    if (!isNode(block)) continue;
    const audio = audioOfBlock(block);
    if (audio) return audio;
  }
  return null;
}

/** A `Label: value` line as [kind, value], or null. */
export function parseFact(line: string): ['episode' | 'season' | 'duration', string] | null {
  const m = FACT.exec(line);
  if (!m) return null;
  const label = (m[1] ?? '').toLowerCase();
  const value = (m[2] ?? '').trim();
  if (!value || value.length > MAX_FACT) return null;
  const kind = label === 'season' ? 'season' : label === 'duration' || label === 'length' || label === 'runtime' ? 'duration' : 'episode';
  return [kind, value];
}

/** The facts of an episode (the first of each kind). */
export function toFacts(blocks: unknown): EpisodeFacts {
  const facts: EpisodeFacts = { episode: null, season: null, duration: null };
  if (!Array.isArray(blocks)) return facts;
  for (const block of blocks) {
    if (!isNode(block) || block.type !== 'paragraph') continue;
    const fact = parseFact(textOf(block));
    if (fact && facts[fact[0]] === null) facts[fact[0]] = fact[1];
  }
  return facts;
}

/** The blocks without the line that holds the audio link (the first one) and without the fact lines. */
export function withoutEpisodeParts(blocks: unknown): unknown[] {
  if (!Array.isArray(blocks)) return [];
  let audioDropped = false;
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const block of blocks) {
    if (isNode(block)) {
      if (!audioDropped && audioOfBlock(block) && isAudioLine(block)) {
        audioDropped = true;
        continue;
      }
      if (block.type === 'paragraph') {
        const fact = parseFact(textOf(block));
        if (fact && !seen.has(fact[0])) {
          seen.add(fact[0]);
          continue;
        }
      }
    }
    out.push(block);
  }
  return out;
}

export interface ListenLink {
  label: string;
  href: string;
}

const MAX_LISTEN = 8;

/** The https links of a page (the `subscribe` page), as "Listen on" buttons: their text and address. */
export function listenLinksOf(blocks: unknown, limit = MAX_LISTEN): ListenLink[] {
  const out: ListenLink[] = [];
  const seen = new Set<string>();
  const walk = (n: unknown) => {
    if (!isNode(n) || out.length >= limit) return;
    if (typeof n.text === 'string' && Array.isArray(n.marks)) {
      for (const m of n.marks) {
        if (!isNode(m) || m.type !== 'link' || !isNode(m.attrs) || typeof m.attrs.href !== 'string') continue;
        const href = m.attrs.href.trim();
        const label = n.text.replace(/\s+/g, ' ').trim().slice(0, 40);
        if (!/^https?:\/\//iu.test(href) || !label || seen.has(href)) continue;
        seen.add(href);
        out.push({ label, href });
      }
    }
    if (Array.isArray(n.content)) for (const c of n.content) walk(c);
  };
  if (Array.isArray(blocks)) for (const b of blocks) walk(b);
  return out;
}
