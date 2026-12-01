import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const socketProxyTarget = env.VITE_SOCKET_PROXY_TARGET || 'http://localhost:3001'

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['offazgame-logo.png', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png'],
        manifest: {
          name: 'offAZgame',
          short_name: 'offAZgame',
          description: 'A multiplayer hub for board games and social play.',
          theme_color: '#7557ff',
          background_color: '#10131f',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
            { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
            { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
          ],
        },
        workbox: {
          navigateFallback: '/index.html',
          globPatterns: ['**/*.{js,css,html,svg,png,ico,woff,woff2}'],
        },
      }),
    ],
    server: {
      host: '0.0.0.0',
      proxy: {
        '/socket.io': { target: socketProxyTarget, changeOrigin: true, ws: true },
        '/health': { target: socketProxyTarget, changeOrigin: true },
      },
    },
  }
})