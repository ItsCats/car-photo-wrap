import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // the built demo works from any folder
  server: { fs: { allow: ['..'] } }, // the finder's model sits outside demo/
  worker: { format: 'es' },
  build: {
    outDir: '../dist/demo',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rolldownOptions: { output: { assetFileNames: 'assets/[name][extname]' } }, // three.js looks for its Draco file by name
  },
});
