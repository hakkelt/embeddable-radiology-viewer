import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Builds the anywidget entry as one self-contained ESM file. anywidget hands the
// module text straight to the browser, so nothing may be split into chunks and
// nothing may be left external.
export default defineConfig({
  build: {
    target: 'es2022',
    outDir: resolve(__dirname, 'spikes/anywidget-bundle/notebook/static'),
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, 'spikes/anywidget-bundle/widget.ts'),
      formats: ['es'],
      fileName: () => 'probe.js',
    },
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
  worker: { format: 'es' },
});
