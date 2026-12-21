import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA as pwa } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    pwa({
      // A new worker waits; src/pwa/update.ts applies it only between sales.
      registerType: 'prompt',
      injectRegister: false, // registered manually from src/pwa/update.ts
      includeAssets: ['icons/icon.svg'],
      workbox: {
        // app shell + self-hosted fonts
        globPatterns: ['**/*.{js,css,html,woff2,svg,png,webmanifest}'],
        navigateFallback: 'index.html',
        // the hub API must never be answered from cache; no runtime caching of /v1/*
        navigateFallbackDenylist: [/^\/v1\//],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
      manifest: {
        name: 'pos-base till',
        short_name: 'Till',
        theme_color: '#11705a',
        background_color: '#fbfaf7',
        display: 'standalone',
        scope: '/',
        start_url: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
