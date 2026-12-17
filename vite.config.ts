import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  // Two dev servers that share one node_modules (a second builder's worktree links it) share Vite's dependency
  // cache as well, and the one that starts later rewrites it under the other: a chunk loaded afterwards (the Gym)
  // then brings a second copy of React ("Invalid hook call"). A dev server can be given a cache of its own.
  cacheDir: process.env.OPENVIEW_VITE_CACHE || 'node_modules/.vite',
  server: {
    port: 3000,
    host: '0.0.0.0',
    proxy: {
      '/api/opencode': {
        target: 'https://opencode.ai',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/opencode/, ''),
      },
      '/api/openrouter': {
        target: 'https://openrouter.ai',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/openrouter/, ''),
      },
      '/api/kronos': {
        target: process.env.KRONOS_URL || 'http://localhost:8088',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/kronos/, ''),
      },
    },
  },
});
