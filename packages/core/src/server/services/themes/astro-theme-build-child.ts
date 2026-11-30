/**
 * Child process for Astro theme builds. The parent kills this process if the build exceeds its timeout.
 * Run with Node's native TypeScript stripping (Node 26) or as the compiled .js file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { build } from 'astro';
import node from '@astrojs/node';

interface BuildRequest {
  root: string;
  srcDir: string;
  publicDir: string;
  outDir: string;
  buildRoot: string;
  modulesDir: string;
}

function inside(root: string, file: string): boolean {
  const rel = relative(resolve(root), resolve(file));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function allowedImport(spec: string, importerFile: string, buildRoot: string): boolean {
  const bare = spec.split('?')[0] ?? spec;
  if (bare.startsWith('\0') || bare.startsWith('/@')) return true;
  if (bare === 'astro' || bare.startsWith('astro:') || bare.startsWith('astro/')) return true;
  if (bare === 'mayocms/theme' || bare.startsWith('mayocms/theme/')) return true;
  if (bare.startsWith('.')) return inside(buildRoot, resolve(importerFile, '..', bare));
  if (isAbsolute(bare) || /^[A-Za-z]:[\\/]/.test(bare) || bare.startsWith('/')) return inside(buildRoot, resolve(bare));
  return false;
}

function guardMessage(id: string): string {
  return `Theme imports "${id}" — themes may only import relative files, "astro" and "mayocms/theme".`;
}

function themeImportGuard(buildRoot: string, srcDir: string) {
  return {
    name: 'mayo-theme-import-guard',
    enforce: 'pre' as const,
    buildStart() {
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
            continue;
          }
          if (!/\.(astro|js|mjs|cjs|ts|tsx|vue|svelte)$/.test(entry.name)) continue;
          const code = readFileSync(full, 'utf8');
          for (const match of code.matchAll(/(?:from\s+|import\s*\(|import\s+|require\(\s*)['"]([^'"]+)['"]/g)) {
            const spec = match[1];
            if (spec && !allowedImport(spec, full, buildRoot)) throw new Error(guardMessage(spec));
          }
        }
      };
      walk(srcDir);
    },
    resolveId(id: string, importer: string | undefined) {
      if (!importer) return null;
      const importerFile = importer.split('?')[0] ?? importer;
      if (!inside(srcDir, importerFile)) return null;
      if (!allowedImport(id, importerFile, buildRoot)) throw new Error(guardMessage((id.split('?')[0] ?? id)));
      return null;
    },
    transform(code: string, id: string) {
      const file = id.split('?')[0] ?? id;
      if (!inside(srcDir, file)) return null;
      const found = code.matchAll(/(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g);
      for (const match of found) {
        const spec = match[1] ?? match[2];
        if (spec && !allowedImport(spec, file, buildRoot)) throw new Error(guardMessage(spec));
      }
      return null;
    },
  };
}

function errorText(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let i = 0; current && i < 6; i++) {
    if (current instanceof Error) {
      parts.push(current.message);
      current = (current as { cause?: unknown }).cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join('\n');
}

const request = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8')) as BuildRequest;

try {
  await build({
    configFile: false,
    root: request.root,
    srcDir: 'src',
    publicDir: 'src/public',
    outDir: 'dist',
    output: 'server',
    adapter: node({ mode: 'middleware' }),
    logLevel: 'error',
    vite: {
      ssr: { external: ['mayocms'] },
      build: {
        assetsInlineLimit: 0,
        rolldownOptions: { external: [/^mayocms($|\/)/] },
      },
      plugins: [themeImportGuard(request.buildRoot, request.srcDir)],
    },
  });
} catch (err) {
  const text = errorText(err);
  process.stderr.write(`${text}\n`);
  process.exit(text.includes('themes may only import') ? 2 : 1);
}
