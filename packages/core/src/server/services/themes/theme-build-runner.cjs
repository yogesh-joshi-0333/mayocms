/**
 * Builds one source Astro theme in a process of its own, started by astro-theme-builder.ts:
 * the site keeps answering during the build, and a build that needs too much memory ends alone.
 * Plain CommonJS so that it runs the same from src/ and dist/. All paths in the job are real paths.
 */
const { basename, dirname, join, relative, resolve } = require('node:path');

// The site stopped or gave up on this build.
process.on('disconnect', () => process.exit(1));

const IMPORT_FORBIDDEN = 'THEME_IMPORT_FORBIDDEN';

function isAllowedImport(id) {
  if (id.startsWith('\0') || id.startsWith('/@')) return true;
  if (id.startsWith('./') || id.startsWith('../') || id.startsWith('/')) return true;
  if (/^[a-zA-Z]:[\\/]/.test(id)) return true;
  if (id === 'astro' || id.startsWith('astro/') || id.startsWith('astro:')) return true;
  return id === 'mayocms/theme' || id.startsWith('mayocms/theme/components/');
}

process.once('message', async (job) => {
  let forbidden = null;
  const normPath = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const packageJson = join(job.packageDir, 'package.json');
  const srcDir = normPath(join(job.buildDir, 'src'));
  const defaultCopy = join(job.buildDir, '_default');
  const defaultCopyDir = normPath(defaultCopy);

  const importGuardPlugin = {
    name: 'mayo-theme-import-guard',
    enforce: 'pre',
    async resolveId(id, importer) {
      const isAstroRuntime =
        id === 'astro' || id.startsWith('astro/') || id === '@astrojs/node' || id.startsWith('@astrojs/node/');
      if (!importer) return isAstroRuntime ? this.resolve(id, packageJson, { skipSelf: true }) : null;

      const rawImporter = resolve(importer.split('?')[0]);
      const cleanImporter = normPath(rawImporter);
      if (cleanImporter.startsWith(defaultCopyDir) && (id.startsWith('./') || id.startsWith('../'))) {
        const targetInCopy = resolve(dirname(rawImporter), id);
        if (!normPath(targetInCopy).startsWith(defaultCopyDir)) {
          return this.resolve(resolve(job.defaultThemeDir, relative(defaultCopy, targetInCopy)), importer, { skipSelf: true });
        }
      }
      if (id === 'mayocms/theme') return { id, external: true };
      if (cleanImporter.startsWith(srcDir) && !isAllowedImport(id)) {
        forbidden = {
          code: IMPORT_FORBIDDEN,
          message: `Theme imports "${id}" — themes may only import relative files, "astro" and "mayocms/theme".`,
          log: `Forbidden import "${id}" in ${basename(cleanImporter)}`,
        };
        throw new Error(forbidden.message);
      }
      if (isAstroRuntime) {
        return (await this.resolve(id, importer, { skipSelf: true })) ?? this.resolve(id, packageJson, { skipSelf: true });
      }
      return null;
    },
  };

  let error = null;
  try {
    const [{ build }, { default: node }] = await Promise.all([import('astro'), import('@astrojs/node')]);
    await build({
      root: job.buildDir,
      srcDir: './src',
      publicDir: './src/public',
      outDir: './dist',
      output: 'server',
      adapter: node({ mode: 'middleware' }),
      base: '/',
      logLevel: 'silent',
      vite: {
        ssr: {
          external: ['mayocms', 'mayocms/theme', 'better-sqlite3', 'pg', 'argon2', 'sharp', 'pino', 'pino-pretty', 'thread-stream'],
        },
        build: { assetsInlineLimit: 0 },
        resolve: { alias: { 'mayocms/theme/components': job.themeComponentsDir } },
        plugins: [importGuardPlugin],
      },
    });
  } catch (err) {
    error = {
      code: 'THEME_BUILD_FAILED',
      message: err instanceof Error ? err.message : 'Theme build failed.',
      log: err instanceof Error ? err.stack || err.message : String(err),
    };
  }
  process.send({ error: forbidden ?? error }, () => process.exit(0));
});
