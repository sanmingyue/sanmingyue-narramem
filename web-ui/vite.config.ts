import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  base: '/api/plugins/narramem/app/',
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../server-plugin/web-dist'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5179,
    proxy: {
      '/api': 'http://127.0.0.1:8000',
      '/csrf-token': 'http://127.0.0.1:8000',
      '/classic': 'http://127.0.0.1:8000',
    },
  },
});
