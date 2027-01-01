import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react-swc';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    // Date tests use local-day semantics; pin the zone so local runs match CI.
    env: { TZ: 'UTC' },
    setupFiles: './tests/setupTests.ts',
    include: ['tests/**/*.test.{ts,tsx}'],
    // The slow jsdom renders are CPU-bound: 2-15 s alone, over 30 s in a full run on a busy machine.
    testTimeout: 120_000,
    coverage: {
      reporter: ['text', 'json', 'html'],
    },
  },
}); 