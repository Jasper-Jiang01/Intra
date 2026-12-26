import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'apps/browser/src/renderer'),
      '@intra/permissions': path.resolve(__dirname, 'packages/permissions/src/index.ts'),
      '@intra/browser-engine': path.resolve(__dirname, 'packages/browser-engine/src/index.ts'),
      '@intra/models': path.resolve(__dirname, 'packages/models/src/index.ts'),
      '@intra/runtime': path.resolve(__dirname, 'packages/runtime/src/index.ts'),
      '@intra/sdk': path.resolve(__dirname, 'packages/sdk/src/index.ts'),
      '@intra/mcp': path.resolve(__dirname, 'packages/mcp-server/src/index.ts'),
    },
  },
  test: {
    include: ['scripts/**/*.test.mjs', 'benchmarks/**/*.test.ts', 'packages/**/*.test.ts', 'apps/browser/src/**/*.test.tsx'],
    environment: 'node',
  },
});
