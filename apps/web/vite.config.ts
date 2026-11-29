import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * `base` est configurable via VITE_BASE_PATH pour l'hébergement GitHub Pages
 * (ex. /Gawjaay/). En local, la racine « / » est utilisée.
 */
export default defineConfig(({ mode }) => ({
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    allowedHosts: ['localhost', '127.0.0.1', '0.0.0.0', '169.254.0.21', '4173-iguxltzxec67pzllu9xns.e2b.app', '4174-iguxltzxec67pzllu9xns.e2b.app'],
  },
}));
