import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'renderer',
  base: './',
  plugins: [react()],
  build: { license: { fileName: 'renderer-licenses.md' }, outDir: '../dist/renderer', emptyOutDir: true, target: 'chrome130' }
});
