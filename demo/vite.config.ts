import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      'geo-tempo': path.resolve(__dirname, '../src/index.ts'),
    },
  },
});
