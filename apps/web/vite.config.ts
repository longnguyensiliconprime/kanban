import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5191,
    strictPort: true,
    // Cùng origin với API → cookie refresh SameSite=Strict hoạt động khi dev.
    proxy: { '/api': process.env.API_URL ?? 'http://localhost:3101' },
  },
  preview: { port: 5191, strictPort: true, proxy: { '/api': process.env.API_URL ?? 'http://localhost:3101' } },
});
