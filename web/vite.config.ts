import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const shared = fileURLToPath(new URL('../shared', import.meta.url))

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@shared': shared } },
  server: { fs: { allow: ['..'] } },
  // Never inline assets as data: URIs; the production CSP only allows same-origin files.
  build: { assetsInlineLimit: 0 },
  test: { include: ['src/**/*.test.ts'] },
})
