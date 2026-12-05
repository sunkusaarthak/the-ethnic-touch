import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiUrl = (env.VITE_API_BASE_URL || process.env.VITE_API_BASE_URL || '').replace(/\/+$/, '')
  const firebaseKeys = {
    apiKey: 'VITE_FIREBASE_API_KEY',
    authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
    projectId: 'VITE_FIREBASE_PROJECT_ID',
    storageBucket: 'VITE_FIREBASE_STORAGE_BUCKET',
    messagingSenderId: 'VITE_FIREBASE_MESSAGING_SENDER_ID',
    appId: 'VITE_FIREBASE_APP_ID',
  }
  const firebaseConfig = Object.fromEntries(Object.entries(firebaseKeys)
    .map(([key, name]) => [key, env[name]])
    .filter(([, value]) => value))
  const adminEnv = baseUrl => `window.__ENV__ = ${JSON.stringify({ VITE_API_BASE_URL: baseUrl, FIREBASE_CONFIG: firebaseConfig })};\n`

  return {
    plugins: [
      react(),
      {
        name: 'sync-admin-env',
        configureServer(server) {
          server.middlewares.use('/admin/env.js', (_request, response) => {
            response.setHeader('Content-Type', 'application/javascript; charset=utf-8')
            response.setHeader('Cache-Control', 'no-store')
            response.end(adminEnv(''))
          })
        },
        closeBundle() {
          const adminDir = path.resolve(__dirname, 'dist/admin')
          if (!fs.existsSync(adminDir)) {
            fs.mkdirSync(adminDir, { recursive: true })
          }
          fs.writeFileSync(path.join(adminDir, 'env.js'), adminEnv(apiUrl), 'utf8')
          console.log(`[Vite Plugin] Generated dist/admin/env.js with VITE_API_BASE_URL: "${apiUrl}"`)
        }
      }
    ],
    build: {
      outDir: 'dist',
      emptyOutDir: true
    },
    server: {
      proxy: {
        '/api': {
          target: 'http://[::1]:8080',
          changeOrigin: true
        }
      }
    }
  }
})
