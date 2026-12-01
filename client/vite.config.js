import process from 'node:process'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), '')
  const multiplayerTarget = environment.VITE_SOCKET_PROXY_TARGET || 'http://localhost:3001'

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/socket.io': {
          target: multiplayerTarget,
          ws: true,
        },
      },
    },
  }
})
