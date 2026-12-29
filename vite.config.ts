import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist',
    // The server's security policy refuses fonts and scripts written inline.
    assetsInlineLimit: 0, emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
