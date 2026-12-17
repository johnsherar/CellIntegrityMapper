/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// `base: './'` keeps the build portable: it can be served from any sub-path
// (GitHub Pages, a static bucket, or a phone's local web server).
export default defineConfig({
  base: './',
  plugins: [preact()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 800,
  },
  test: {
    include: ['tests/unit/**/*.test.{ts,mjs}'],
    environment: 'node',
  },
});
