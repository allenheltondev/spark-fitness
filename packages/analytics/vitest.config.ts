import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'analytics',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
