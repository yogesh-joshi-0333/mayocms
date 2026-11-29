import { defineConfig } from 'astro/config';
import node from '@astrojs/node';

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
    ssr: {
      noExternal: [],
    },
  },
});
