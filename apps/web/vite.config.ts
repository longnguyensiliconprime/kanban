import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.WEB_PORT ?? 5191),
    strictPort: true,
    // Cùng origin với API → cookie refresh SameSite=Strict hoạt động khi dev.
    // ws: true → Socket.IO (/api/socket.io) đi qua cùng proxy.
    proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:3101', ws: true } },
  },
  preview: { port: 5191, strictPort: true, proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:3101', ws: true } } },
});
