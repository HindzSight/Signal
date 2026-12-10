import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// The public landing page (hindzsight.github.io/Signal). It shares the
// dashboard's theme and Liquid Glass components, but builds on its own so
// none of it ends up inside the desktop or Android app.
// Screenshots come from docs/, which the README also links to.
export default defineConfig({
  root: path.resolve(__dirname, 'site'),
  base: '/Signal/',
  publicDir: path.resolve(__dirname, '../docs'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-site'),
    emptyOutDir: true,
  },
});
