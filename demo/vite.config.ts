import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  base: '/geo-tempo/',
  resolve: {
    alias: {
      'geo-tempo': path.resolve(__dirname, '../src/index.ts'),
    },
  },
});
