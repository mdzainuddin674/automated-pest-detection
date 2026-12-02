import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const { VITE_BACKEND_URL = 'http://127.0.0.1:8000' } = loadEnv(mode, process.cwd(), 'VITE_')

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': {
          target: VITE_BACKEND_URL,
          changeOrigin: true,
        },
        '/outputs': {
          target: VITE_BACKEND_URL,
          changeOrigin: true,
        },
        '/ws': {
          target: VITE_BACKEND_URL,
          changeOrigin: true,
          ws: true,
        },
      },
    },
  }
})
