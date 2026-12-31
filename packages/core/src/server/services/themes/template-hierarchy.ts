/**
 * @module services/themes/template-hierarchy.ts
 * @description WordPress-style template hierarchy resolver:
 *   single-{postType} -> single
 *   page-{slug}       -> page
 *   category-{slug}   -> category -> archive
 *   tag-{slug}        -> tag      -> archive
 *   author-{username} -> author   -> archive
 *   date              -> date     -> archive
 *   search            -> search
 *   404               -> 404
 *   index             -> index
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getSiteDir, PACKAGE_DIR } from '../../config/paths.js';

export type TemplateRouteKind =
  | 'single'
  | 'page'
  | 'category'
  | 'tag'
  | 'author'
  | 'date'
  | 'archive'
  | 'search'
  | '404'
  | 'index';

export interface ResolvedTemplate {
  templateName: string;
  candidatesChecked: string[];
  filePath: string | null;
}

export function getTemplateCandidates(kind: TemplateRouteKind, slugOrType?: string): string[] {
  const clean = (slugOrType ?? '').replace(/[^a-z0-9_-]/gi, '');
  switch (kind) {
    case 'single':
      return clean ? [`single-${clean}`, 'single'] : ['single'];
    case 'page':
      return clean ? [`page-${clean}`, 'page'] : ['page'];
    case 'category':
      return clean ? [`category-${clean}`, 'category', 'archive'] : ['category', 'archive'];
    case 'tag':
      return clean ? [`tag-${clean}`, 'tag', 'archive'] : ['tag', 'archive'];
    case 'author':
      return clean ? [`author-${clean}`, 'author', 'archive'] : ['author', 'archive'];
    case 'date':
      return ['date', 'archive'];
    case 'archive':
      return clean ? [`archive-${clean}`, 'archive'] : ['archive'];
    case 'search':
      return ['search'];
    case '404':
      return ['404'];
    case 'index':
      return ['index'];
  }
}

export function resolveTemplateHierarchy(
  kind: TemplateRouteKind,
  slugOrType: string | undefined,
  activeThemeSlug: string = 'default',
  baseDir: string = getSiteDir()
): ResolvedTemplate {
  const candidates = getTemplateCandidates(kind, slugOrType);
  const siteTemplatesDir = join(baseDir, 'themes', activeThemeSlug, 'templates');
  const templatesDir =
    existsSync(siteTemplatesDir) || activeThemeSlug !== 'default'
      ? siteTemplatesDir
      : join(PACKAGE_DIR, 'themes', 'default', 'templates');

  for (const name of candidates) {
    for (const ext of ['.astro', '.html']) {
      const candidatePath = join(templatesDir, `${name}${ext}`);
      if (existsSync(candidatePath)) {
        return {
          templateName: name,
          candidatesChecked: candidates,
          filePath: candidatePath,
        };
      }
    }
  }

  return {
    templateName: candidates[candidates.length - 1] ?? kind,
    candidatesChecked: candidates,
    filePath: null,
  };
}
