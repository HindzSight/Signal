import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// The public landing page (hindzsight.github.io/Signal). It shares the
// dashboard's theme and Liquid Glass components, but builds on its own so
// none of it ends up inside the desktop or Android app.
// Screenshots come from docs/, which the README also links to.
//
// Two extra pages are embedded in it as live demos:
// - demo.html: the real dashboard (src/App.tsx), with the server API and its
//   live update stream swapped for an in-browser fake (site/demo/).
// - recipient-demo.html: the real recipient page (src/recipient/), with its
//   network module swapped for a made-up folder (site/demo/recipient-net.ts).
const site = (p: string) => path.resolve(__dirname, 'site', p);

export default defineConfig({
  root: path.resolve(__dirname, 'site'),
  base: '/Signal/',
  publicDir: path.resolve(__dirname, '../docs'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@\/lib\/api$/, replacement: site('demo/api.ts') },
      { find: /^@\/hooks\/useShares$/, replacement: site('demo/useShares.ts') },
      { find: /^@\/recipient\/net$/, replacement: site('demo/recipient-net.ts') },
      { find: '@', replacement: path.resolve(__dirname, './src') },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-site'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: site('index.html'),
        demo: site('demo.html'),
        recipient: site('recipient-demo.html'),
      },
    },
  },
});
