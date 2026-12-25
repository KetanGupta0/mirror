import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// The built app goes into Laravel's public/app folder, so one PHP app serves everything
// (shared hosting runs PHP only). In development, /api is forwarded to `php artisan serve`.
export default defineConfig({
  plugins: [vue()],
  base: '/app/',
  build: { outDir: '../api/public/app', emptyOutDir: true },
  server: {
    host: '127.0.0.1', // keep the dev server off the network
    proxy: { '/api': { target: process.env.API_URL || 'http://127.0.0.1:8000' } },
  },
})
