import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'
import { createBackend } from './server/backend.js'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['AI_', 'SUPABASE_', 'OFFER_', 'VITE_SUPABASE_URL', 'CRON_SECRET'])
  const backend = createBackend({ ...env, OFFER_LOCAL_AI: 'true' })
  const install = server => {
    server.middlewares.use('/api/offer', (req, res) => backend(req, res, req.url.split('?')[0].slice(1)))
  }
  return {
    plugins: [vue(), { name: 'offer-backend', configureServer: install, configurePreviewServer: install }],
    envPrefix: 'OFFER_PUBLIC_',
    resolve: { alias: { '@': resolve(__dirname, 'src') } }
  }
})
