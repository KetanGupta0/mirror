import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// In development the dev server forwards API calls the same way the production proxy does:
// objects/versions and WebSockets go to the sync server, everything else to Laravel.
const SYNC = process.env.SYNC_URL || 'http://127.0.0.1:4000'
const API = process.env.API_URL || 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1', // keep the dev server off the network
    proxy: {
      '^/api/boards/[^/]+/(objects|versions)': { target: SYNC },
      '/api': { target: API },
      '/ws': { target: SYNC, ws: true },
    },
  },
})
