import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  build: {
    rollupOptions: {
      input: ['index.html', 'capture-overlay.html'],
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
})
