import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = process.env.BR_SERVER ?? 'http://localhost:3210';

// base './' so the same build works on GitHub Pages (sub-path) and on the game server.
export default defineConfig({
  root: path.join(here, 'src/client'),
  base: './',
  publicDir: path.join(here, 'public'),
  plugins: [react()],
  build: { outDir: path.join(here, 'dist'), emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': SERVER,
      '/socket.io': { target: SERVER.replace('http', 'ws'), ws: true },
    },
  },
});
