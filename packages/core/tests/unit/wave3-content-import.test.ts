import AdmZip from 'adm-zip';
import { describe, expect, it } from 'vitest';
import { parseGenericZipImport } from '../../src/server/services/importer/generic-import.js';

const mediumPost = (title: string) => `<!DOCTYPE html><html><head><title>${title} – Medium</title>
<link rel="canonical" href="https://medium.com/@someone/${title.toLowerCase().replace(/\s+/g, '-')}-1234abcd" /></head>
<body><article class="h-entry"><h1>${title}</h1>
<section class="e-content"><p>Body of ${title}.</p></section></article></body></html>`;

describe('Medium HTML zip import (task 77)', () => {
  it('imports the posts/ HTML files of a Medium export and skips profile/bookmarks pages', () => {
    const zip = new AdmZip();
    zip.addFile('posts/2024-01-02_first-story-1234abcd.html', Buffer.from(mediumPost('First Story')));
    zip.addFile('posts/2024-02-03_second-story-5678efab.html', Buffer.from(mediumPost('Second Story')));
    zip.addFile('profile/profile.html', Buffer.from(mediumPost('Profile Page')));
    zip.addFile('bookmarks/bookmarks.html', Buffer.from(mediumPost('Bookmarks Page')));
    zip.addFile('claps/claps.html', Buffer.from(mediumPost('Claps Page')));
    const { posts, files } = parseGenericZipImport(zip.toBuffer());
    expect(files).toBe(2);
    expect(posts.map((p) => p.title).sort()).toEqual(['First Story', 'Second Story']);
    expect(posts.every((p) => p.status === 'draft')).toBe(true);
  });

  it('imports plain HTML files when the archive has no posts/ folder', () => {
    const zip = new AdmZip();
    zip.addFile('hello.html', Buffer.from(mediumPost('Hello There')));
    zip.addFile('notes/page.htm', Buffer.from(mediumPost('Nested Page')));
    const { posts, files } = parseGenericZipImport(zip.toBuffer());
    expect(files).toBe(2);
    expect(posts.map((p) => p.title).sort()).toEqual(['Hello There', 'Nested Page']);
  });
});
