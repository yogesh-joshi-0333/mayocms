import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  normalizeEmbedUrl,
  oembedEndpointFor,
  parseOembedResponse,
  renderEmbedHtml,
} from '../../src/server/services/content/embeds.js';
import { fetchOembed } from '../../src/server/routes/embed.js';

/** Tasks 72/73 depth: real share links, strict allow-list, least-privilege frames. */
describe('embed share-link normalisation (72/73)', () => {
  it('accepts the Google Maps links people actually copy, as a click-to-load embed', () => {
    expect(normalizeEmbedUrl('https://www.google.com/maps/place/Eiffel+Tower/@48.8584,2.2945,17z/data=!3m1!4b1')?.url)
      .toBe('https://www.google.com/maps?q=Eiffel%20Tower&output=embed');
    expect(normalizeEmbedUrl('https://www.google.com/maps/search/?api=1&query=central+park+nyc')?.url)
      .toBe('https://www.google.com/maps?q=central%20park%20nyc&output=embed');
    expect(normalizeEmbedUrl('https://maps.google.com/?q=Ahmedabad&z=12')?.url)
      .toBe('https://www.google.com/maps?q=Ahmedabad&output=embed');
    expect(normalizeEmbedUrl('https://www.google.com/maps/@23.0225,72.5714,13z')?.url)
      .toBe('https://www.google.com/maps?q=23.0225%2C72.5714&output=embed');
    // A real copied /maps/embed pb value is longer than the old 1000-char URL cap.
    const pb = `!1m18!1m12!${'a'.repeat(1400)}`;
    expect(normalizeEmbedUrl(`https://www.google.com/maps/embed?pb=${pb}`)?.provider).toBe('google-maps');
    expect(normalizeEmbedUrl('https://www.google.com/maps/place/%3Cscript%3E/@999,999,17z')).toBeNull();
    expect(normalizeEmbedUrl(`https://www.google.com/maps?q=${'x'.repeat(300)}`)).toBeNull();
  });

  it('accepts OpenStreetMap share links and validates bbox/marker ranges', () => {
    const osm = normalizeEmbedUrl('https://www.openstreetmap.org/#map=13/23.0225/72.5714');
    expect(osm?.provider).toBe('openstreetmap');
    expect(osm?.url).toContain('https://www.openstreetmap.org/export/embed.html?bbox=');
    expect(osm?.url).toContain('marker=23.0225%2C72.5714');
    expect(normalizeEmbedUrl('https://www.openstreetmap.org/?mlat=23.0225&mlon=72.5714&zoom=13')?.provider)
      .toBe('openstreetmap');
    expect(normalizeEmbedUrl('https://www.openstreetmap.org/export/embed.html?bbox=999,999,1000,1000')).toBeNull();
    expect(normalizeEmbedUrl('https://www.openstreetmap.org/export/embed.html?bbox=72.5,23.0,72.4,23.1')).toBeNull();
    expect(normalizeEmbedUrl('https://www.openstreetmap.org/export/embed.html?bbox=1..2,3,4,5')).toBeNull();
    expect(normalizeEmbedUrl('https://www.openstreetmap.org/#map=13/999/72.5')).toBeNull();
  });

  it('accepts YouTube playlists and Vimeo channel/group links; oEmbed stays id-only', () => {
    expect(normalizeEmbedUrl('https://www.youtube.com/playlist?list=PL1234567890abcdef')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/videoseries?list=PL1234567890abcdef');
    expect(normalizeEmbedUrl('https://www.youtube.com/embed/videoseries?list=PL1234567890abcdef')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/videoseries?list=PL1234567890abcdef');
    expect(oembedEndpointFor('https://www.youtube.com/playlist?list=PL1234567890abcdef')).toBeNull();
    expect(normalizeEmbedUrl('https://vimeo.com/channels/staffpicks/123456789')?.url)
      .toBe('https://player.vimeo.com/video/123456789');
    expect(normalizeEmbedUrl('https://vimeo.com/groups/filmmakers/videos/123456789/abcdef1234')?.url)
      .toBe('https://player.vimeo.com/video/123456789?h=abcdef1234');
  });

  it('refuses non-default ports and surplus path segments on allow-listed hosts', () => {
    expect(normalizeEmbedUrl('https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(normalizeEmbedUrl('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC/extra')).toBeNull();
    expect(normalizeEmbedUrl('https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC/extra')).toBeNull();
    expect(normalizeEmbedUrl('https://www.youtube.com./watch?v=dQw4w9WgXcQ')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  });
});

describe('embed frame privileges (72/73)', () => {
  it('grants each provider only the permissions it needs, never sensors/clipboard', () => {
    const video = renderEmbedHtml({ url: 'https://youtu.be/dQw4w9WgXcQ', title: 'V' }, false);
    expect(video).toContain('allow="autoplay; encrypted-media; picture-in-picture"');
    expect(video).not.toContain('accelerometer');
    const map = renderEmbedHtml({ url: 'https://www.google.com/maps?q=Ahmedabad', title: 'Map' }, false);
    expect(map).toContain('<iframe');
    expect(map).not.toContain('allow=');
    expect(map).toContain('aspect-ratio:4/3');
    const track = renderEmbedHtml({ url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', title: 'Song' }, false);
    expect(track).toContain('height:152px');
    expect(track).not.toContain('clipboard');
    for (const html of [video, map, track]) {
      expect(html).toContain('sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"');
      expect(html).not.toContain('allow-top-navigation');
      expect(html).not.toContain('allow-popups-to-escape-sandbox');
      expect(html).not.toContain('allow-forms');
      expect(html).not.toContain('allow-downloads');
    }
  });

  it('click-to-load placeholder names the embed for screen readers and ships no iframe', () => {
    const html = renderEmbedHtml({ url: 'https://www.google.com/maps?q=Ahmedabad', title: 'Our office map' }, true);
    expect(html).not.toContain('<iframe');
    expect(html).toContain('aria-label="Load embedded content: Our office map (www.google.com)"');
  });

  it('parts.js re-checks the allow-list before framing and moves focus into the frame', () => {
    const parts = readFileSync(join(process.cwd(), 'src/server/parts/parts.js'), 'utf8');
    const embedSection = parts.slice(parts.indexOf('Click-to-load embeds'));
    expect(embedSection).toContain('www.youtube-nocookie.com');
    expect(embedSection).toContain('player.vimeo.com');
    expect(embedSection).toContain('open.spotify.com');
    expect(embedSection).toContain('www.openstreetmap.org');
    expect(embedSection).not.toContain('accelerometer');
    expect(embedSection).toContain('frame.focus()');
  });
});

describe('oEmbed answer hardening (72)', () => {
  it('keeps thumbnails only from the known provider image hosts', () => {
    expect(parseOembedResponse({ thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg' })?.thumbnailUrl)
      .toBe('https://i.ytimg.com/vi/x/hq.jpg');
    expect(parseOembedResponse({ thumbnail_url: 'https://i.vimeocdn.com/video/1.jpg' })?.thumbnailUrl)
      .toBe('https://i.vimeocdn.com/video/1.jpg');
    expect(parseOembedResponse({ thumbnail_url: 'https://i.scdn.co/image/abc' })?.thumbnailUrl)
      .toBe('https://i.scdn.co/image/abc');
    expect(parseOembedResponse({ thumbnail_url: 'https://169.254.169.254/latest/meta-data' })?.thumbnailUrl).toBeNull();
    expect(parseOembedResponse({ thumbnail_url: 'https://i.ytimg.com.evil.example/x.jpg' })?.thumbnailUrl).toBeNull();
    expect(parseOembedResponse({ thumbnail_url: 'https://i.ytimg.com:8443/x.jpg' })?.thumbnailUrl).toBeNull();
  });
});

describe('oEmbed proxy fetch bounds (72)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses redirects and non-JSON answers without following them', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://169.254.169.254/' } })));
    expect(await fetchOembed('https://www.youtube.com/oembed?url=x')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>no</html>', { status: 200, headers: { 'content-type': 'text/html' } })));
    expect(await fetchOembed('https://www.youtube.com/oembed?url=x')).toBeNull();
  });

  it('stops reading an oversized provider answer instead of buffering it whole', async () => {
    const big = JSON.stringify({ title: 'x'.repeat(200_000) });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(big, { status: 200, headers: { 'content-type': 'application/json' } })));
    expect(await fetchOembed('https://www.youtube.com/oembed?url=x')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ title: 'Clip' }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } })));
    expect((await fetchOembed('https://www.youtube.com/oembed?url=x'))?.title).toBe('Clip');
  });
});
