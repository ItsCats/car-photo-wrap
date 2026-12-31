import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // the built page works from any folder
  server: { fs: { allow: ['..'] } }, // the finder's model sits outside demo/
  worker: { format: 'es' },
  build: { outDir: '../dist/demo', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
});
