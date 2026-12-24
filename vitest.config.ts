import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@intra/permissions': path.resolve(__dirname, 'packages/permissions/src/index.ts'),
      '@intra/browser-engine': path.resolve(__dirname, 'packages/browser-engine/src/index.ts'),
      '@intra/models': path.resolve(__dirname, 'packages/models/src/index.ts'),
      '@intra/runtime': path.resolve(__dirname, 'packages/runtime/src/index.ts'),
      '@intra/sdk': path.resolve(__dirname, 'packages/sdk/src/index.ts'),
      '@intra/mcp': path.resolve(__dirname, 'packages/mcp-server/src/index.ts'),
      '@intra/agent-compare-plans': path.resolve(__dirname, 'agents/compare-plans/src/index.ts'),
    },
  },
  test: {
    include: ['benchmarks/**/*.test.ts', 'packages/**/*.test.ts', 'agents/**/*.test.ts'],
    environment: 'node',
  },
});
