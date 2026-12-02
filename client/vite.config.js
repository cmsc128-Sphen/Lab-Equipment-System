import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

import { configureBookingProxy } from './dev/bookingProxy.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        configure: (proxy) => configureBookingProxy(proxy),
      },
    },
  },
})
