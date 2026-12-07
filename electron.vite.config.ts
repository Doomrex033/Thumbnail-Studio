import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    build: {
      outDir: 'dist-electron/main',
      rollupOptions: {
        external: ['electron', 'ffmpeg-static', 'ffprobe-static', '@napi-rs/canvas', 'electron-store', '@huggingface/transformers', 'onnxruntime-node', 'sharp']
      }
    }
  },
  preload: {
    build: {
      outDir: 'dist-electron/preload',
      rollupOptions: { external: ['electron'] }
    }
  },
  renderer: {
    root: '.',
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      rollupOptions: { input: 'index.html' }
    },
    plugins: [react()]
  }
});
