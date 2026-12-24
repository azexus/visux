import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const shared = resolve('src/shared');

export default defineConfig({
  main: { resolve: { alias: { '@shared': shared } } },
  preload: {
    resolve: { alias: { '@shared': shared } },
    // A sandboxed preload script has to be CommonJS.
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    resolve: { alias: { '@shared': shared } },
    plugins: [react()],
    worker: { format: 'es' },
    // Inlined assets would need data: URLs in the content security policy.
    build: { assetsInlineLimit: 0 }
  }
});
