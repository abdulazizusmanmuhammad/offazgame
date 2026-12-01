import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const socketProxyTarget = env.VITE_SOCKET_PROXY_TARGET || 'http://localhost:3001'

  return {
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      proxy: {
        '/socket.io': {
          target: socketProxyTarget,
          changeOrigin: true,
          ws: true,
        },
        '/health': {
          target: socketProxyTarget,
          changeOrigin: true,
        },
      },
    },
  }
})