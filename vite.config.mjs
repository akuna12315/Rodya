import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  base: './',
  build: {
    target: process.env.DASHOU_FRONTEND_LEGACY === '1' ? 'chrome109' : 'baseline-widely-available'
  }
})
