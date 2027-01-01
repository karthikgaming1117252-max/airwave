import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/apple-touch-icon.png',
        'audio/airwave-worklet.js',
        'mediapipe/models/hand_landmarker.task',
        'mediapipe/wasm/*',
      ],
      manifest: {
        name: 'AIRWAVE — AR Musical Instrument Studio',
        short_name: 'AIRWAVE',
        description:
          'Cross-platform AR musical instrument studio with real-time two-hand tracking and AudioWorklet synthesis for Ubuntu and Android.',
        theme_color: '#090d14',
        background_color: '#090d14',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        categories: ['music', 'multimedia', 'entertainment'],
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,task}'],
        maximumFileSizeToCacheInBytes: 25 * 1024 * 1024,
      },
    }),
  ],
});
