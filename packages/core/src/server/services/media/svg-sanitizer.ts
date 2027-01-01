/**
 * @module services/media/svg-sanitizer.ts
 * @description Sanitized-only SVG uploads (owner decision 2026-12-29, DP-H1).
 * The document is rebuilt from an element/attribute allow-list: script,
 * foreignObject, animation, event handlers, external references (image/use/
 * href to anything but an in-document #id), style elements and unsafe style
 * values never survive. Uploads are also served with nosniff + a sandbox CSP
 * (upload-headers.ts), so even a direct visit cannot run as a page.
 * Returns null when the file is not a usable SVG at all.
 */

const MAX_SVG_BYTES = 512 * 1024;
/** The only namespace URI an xlink prefix may declare; never copied from input. */
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const MAX_ELEMENTS = 5000;

const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'symbol', 'use',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textpath',
  'clippath', 'mask', 'pattern', 'marker',
  'lineargradient', 'radialgradient', 'stop',
  'filter', 'fegaussianblur', 'feoffset', 'feflood', 'fecomposite', 'femerge', 'femergenode',
  'fecolormatrix', 'feblend', 'fedropshadow',
]);

/** Canonical casing for elements whose SVG name is camelCase. */
const ELEMENT_CASE: Record<string, string> = {
  clippath: 'clipPath', lineargradient: 'linearGradient', radialgradient: 'radialGradient',
  textpath: 'textPath', fegaussianblur: 'feGaussianBlur', feoffset: 'feOffset', feflood: 'feFlood',
  fecomposite: 'feComposite', femerge: 'feMerge', femergenode: 'feMergeNode',
  fecolormatrix: 'feColorMatrix', feblend: 'feBlend', fedropshadow: 'feDropShadow',
};

const ALLOWED_ATTRS = new Set([
  'id', 'class', 'transform', 'opacity', 'color', 'visibility', 'display',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit',
  'clip-path', 'clip-rule', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end',
  'd', 'points', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'width', 'height', 'viewbox', 'preserveaspectratio', 'xmlns', 'xmlns:xlink',
  'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing',
  'text-anchor', 'dominant-baseline', 'alignment-baseline', 'dx', 'dy', 'rotate', 'textlength',
  'gradientunits', 'gradienttransform', 'spreadmethod', 'offset', 'stop-color', 'stop-opacity',
  'patternunits', 'patterntransform', 'patterncontentunits',
  'markerunits', 'markerwidth', 'markerheight', 'refx', 'refy', 'orient',
  'clippathunits', 'maskunits', 'maskcontentunits',
  'stddeviation', 'in', 'in2', 'result', 'mode', 'operator', 'k1', 'k2', 'k3', 'k4',
  'type', 'values', 'flood-color', 'flood-opacity', 'dx', 'dy',
  'href', 'xlink:href', 'style', 'aria-label', 'role',
]);

const ATTR_CASE: Record<string, string> = {
  viewbox: 'viewBox', preserveaspectratio: 'preserveAspectRatio',
  gradientunits: 'gradientUnits', gradienttransform: 'gradientTransform', spreadmethod: 'spreadMethod',
  patternunits: 'patternUnits', patterntransform: 'patternTransform', patterncontentunits: 'patternContentUnits',
  markerunits: 'markerUnits', markerwidth: 'markerWidth', markerheight: 'markerHeight',
  refx: 'refX', refy: 'refY', clippathunits: 'clipPathUnits', maskunits: 'maskUnits',
  maskcontentunits: 'maskContentUnits', stddeviation: 'stdDeviation', textlength: 'textLength',
};

function decodeEntities(v: string): string {
  return v
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#([0-9]+);/g, (_m, d: string) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// XML 1.0 forbids most control characters; a numeric entity can still smuggle one in
// (&#1;), and the rebuilt document must stay valid XML wherever it is served or inlined.
const stripControls = (v: string): string => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
const escapeText = (v: string): string => stripControls(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (v: string): string => escapeText(v).replace(/"/g, '&quot;');

/** A paint/reference value is safe only as a plain colour/keyword or an in-document url(#id). */
function safePaint(v: string): boolean {
  const t = v.trim();
  if (/^url\(\s*#[A-Za-z_][\w:.-]*\s*\)$/i.test(t)) return true;
  return !/url\s*\(|image-set|cross-fade|expression|javascript:|data:|[<>"']/i.test(t);
}

/** Presentation properties an inline style may set; layout (position, inset, z-index, ...) never survives. */
const ALLOWED_STYLE_PROPS = new Set([
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit',
  'color', 'opacity', 'visibility', 'display', 'clip-path', 'clip-rule', 'mask', 'filter',
  'marker', 'marker-start', 'marker-mid', 'marker-end',
  'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing',
  'text-anchor', 'dominant-baseline', 'alignment-baseline',
  'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity', 'lighting-color',
  'shape-rendering', 'text-rendering', 'image-rendering', 'pointer-events', 'overflow', 'cursor',
  'transform', 'transform-origin',
]);

/** Inline style: presentation declarations only (no url(), no expressions, no imports, no layout). */
function safeStyle(v: string): string | null {
  const kept: string[] = [];
  for (const decl of v.split(';')) {
    const m = decl.match(/^\s*([a-z-]+)\s*:\s*([^;{}]+)$/i);
    if (!m) continue;
    const prop = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (!ALLOWED_STYLE_PROPS.has(prop)) continue;
    if (/url\s*\(|image-set|cross-fade|expression|javascript:|data:|@import|[<>"'\\]/i.test(value)) continue;
    kept.push(`${prop}:${value}`);
  }
  return kept.length ? kept.join(';') : null;
}

function cleanAttrs(raw: string): string {
  let out = '';
  const seen = new Set<string>();
  for (const m of raw.matchAll(/(?:^|\s)([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    const name = m[1]!.toLowerCase();
    if (seen.has(name) || !ALLOWED_ATTRS.has(name)) continue;
    seen.add(name);
    let value = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
    if (name === 'href' || name === 'xlink:href') {
      // In-document references only (<use href="#icon">); never a URL.
      if (!/^#[A-Za-z_][\w:.-]*$/.test(value.trim())) continue;
      value = value.trim();
    } else if (name === 'xmlns') {
      value = 'http://www.w3.org/2000/svg';
    } else if (name === 'xmlns:xlink') {
      // Kept only in canonical form, so a kept xlink:href always has its
      // namespace declared (an undeclared prefix is invalid XML) and a foreign
      // namespace URI is never copied through.
      value = XLINK_NS;
    } else if (name === 'style') {
      const style = safeStyle(value);
      if (!style) continue;
      value = style;
    } else if (['fill', 'stroke', 'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'color', 'stop-color', 'flood-color'].includes(name)) {
      if (!safePaint(value)) continue;
    } else if (/javascript:|data:text|vbscript:|url\s*\(|image-set/i.test(value)) {
      continue;
    }
    out += ` ${ATTR_CASE[name] ?? name}="${escapeAttr(value)}"`;
  }
  return out;
}

export interface SanitizedSvg {
  svg: string;
  width: number | null;
  height: number | null;
}

function sizeOf(rootAttrs: string): { width: number | null; height: number | null } {
  const attr = (name: string): string | null =>
    rootAttrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1] ?? null;
  const num = (v: string | null): number | null => {
    const n = v === null ? NaN : Number.parseFloat(v);
    return Number.isFinite(n) && n > 0 && n <= 100_000 ? Math.round(n) : null;
  };
  let width = num(attr('width'));
  let height = num(attr('height'));
  if (width === null || height === null) {
    const vb = (attr('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite)) {
      width = width ?? num(String(vb[2]));
      height = height ?? num(String(vb[3]));
    }
  }
  return { width, height };
}

/**
 * Rebuilds an SVG from the allow-list, or null when it is not an SVG, carries
 * DOCTYPE entities (XXE/billion-laughs surface), or is too large/complex.
 */
export function sanitizeSvg(buffer: Buffer): SanitizedSvg | null {
  if (buffer.length === 0 || buffer.length > MAX_SVG_BYTES) return null;
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  if (/<!ENTITY/i.test(text)) return null;

  const out: string[] = [];
  const stack: string[] = [];
  let rootAttrs: string | null = null;
  let elements = 0;
  let i = 0;
  // Depth inside a dropped element (script/foreignObject/...): children go too.
  let dropDepth = 0;
  let usesXlinkHref = false;

  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      if (dropDepth === 0 && stack.length > 0) out.push(escapeText(decodeEntities(text.slice(i))));
      break;
    }
    if (lt > i && dropDepth === 0 && stack.length > 0) {
      out.push(escapeText(decodeEntities(text.slice(i, lt))));
    }
    // Comments, prolog, doctype, CDATA: never copied through.
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end === -1) return null;
      if (dropDepth === 0 && stack.length > 0) out.push(escapeText(text.slice(lt + 9, end)));
      i = end + 3;
      continue;
    }
    if (text.startsWith('<?', lt) || /^<!doctype/i.test(text.slice(lt, lt + 9))) {
      const end = text.indexOf('>', lt);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    const tagRe = /<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/y;
    tagRe.lastIndex = lt;
    const tag = tagRe.exec(text);
    if (!tag) return null; // malformed markup is invalid XML; refuse, never rescan
    i = lt + tag[0].length;
    const closing = tag[1] === '/';
    const rawName = tag[2]!.toLowerCase().replace(/^[^:]+:/, '');
    const selfClosing = tag[4] === '/';

    if (!ALLOWED_ELEMENTS.has(rawName)) {
      // Links are unwrapped (children kept, the link itself never survives);
      // everything else disallowed drops with its children.
      if (rawName !== 'a') {
        if (!closing && !selfClosing) dropDepth++;
        else if (closing && dropDepth > 0) dropDepth--;
      }
      continue;
    }
    if (dropDepth > 0) {
      if (!closing && !selfClosing) dropDepth++;
      else if (closing) dropDepth--;
      continue;
    }
    const name = ELEMENT_CASE[rawName] ?? rawName;
    if (closing) {
      // Close up to the matching open element; ignore unmatched closers.
      const at = stack.lastIndexOf(name);
      if (at === -1) continue;
      while (stack.length > at) out.push(`</${stack.pop()}>`);
      if (stack.length === 0) break; // root closed: trailing content is not part of the image
      continue;
    }
    if (++elements > MAX_ELEMENTS) return null;
    if (stack.length === 0) {
      if (rawName !== 'svg' || rootAttrs !== null) return null; // one <svg> root only
      rootAttrs = cleanAttrs(tag[3] ?? '');
      if (/(?:^|\s)xlink:href="/.test(rootAttrs)) usesXlinkHref = true;
      if (!/xmlns=/.test(rootAttrs)) rootAttrs += ' xmlns="http://www.w3.org/2000/svg"';
      out.push(`<svg${rootAttrs}${selfClosing ? '/>' : '>'}`);
      if (selfClosing) break;
      stack.push('svg');
      continue;
    }
    const attrs = cleanAttrs(tag[3] ?? '');
    if (/(?:^|\s)xlink:href="/.test(attrs)) usesXlinkHref = true;
    out.push(`<${name}${attrs}${selfClosing ? '/>' : '>'}`);
    if (!selfClosing) stack.push(name);
  }

  if (rootAttrs === null) return null;
  // A kept xlink:href needs its prefix declared on the root even when the
  // upload omitted the declaration (or declared it only on a child).
  if (usesXlinkHref && !/(?:^|\s)xmlns:xlink="/.test(rootAttrs)) {
    out[0] = out[0]!.replace(/^<svg/, `<svg xmlns:xlink="${XLINK_NS}"`);
  }
  while (stack.length > 0) out.push(`</${stack.pop()}>`);
  const { width, height } = sizeOf(rootAttrs);
  return { svg: out.join(''), width, height };
}
