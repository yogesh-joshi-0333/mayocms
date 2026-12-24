import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  output: 'server',
  adapter: node({
    mode: 'middleware',
  }),
  srcDir: './src/client',
  outDir: './dist/client',
  vite: {
    // Never inline scripts: the server CSP is script-src 'self', which blocks inline <script>.
    build: { assetsInlineLimit: 0 },
    resolve: {
      alias: {
        'mayocms/theme': fileURLToPath(new URL('./src/server/theme-api.ts', import.meta.url)),
      },
    },
    // Only declared dependencies may stay imports: anything else would depend on how npm lays out node_modules.
    // Astro and its adapter hold the entry files, which must be bundled.
    ssr: {
      noExternal: true,
      external: ['mayocms', ...Object.keys(pkg.dependencies).filter((name) => !/^(astro$|@astrojs\/)/.test(name))],
    },
  },
});
