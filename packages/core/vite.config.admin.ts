import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  root: resolve(process.cwd(), 'src/admin'),
  base: '/admin-assets/',
  build: {
    outDir: resolve(process.cwd(), 'dist/admin'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        admin: resolve(process.cwd(), 'src/admin/index.html'),
        setup: resolve(process.cwd(), 'src/admin/setup.html'),
      },
    },
  },
});
