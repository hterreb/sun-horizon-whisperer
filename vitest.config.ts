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
    // The SunTracker tests render the whole app and step a fake clock: 1 to 4 s alone, but over
    // the default 5 s on a busy computer (load 36 on 12 cores, 2027-01-01). 30 s is the value
    // that the longest-running test there already uses.
    testTimeout: 30_000,
    coverage: {
      reporter: ['text', 'json', 'html'],
    },
  },
}); 