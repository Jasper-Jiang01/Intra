import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const workspaceAliases = {
  '@intra/permissions': path.resolve(__dirname, '../../packages/permissions/src/index.ts'),
  '@intra/browser-engine': path.resolve(__dirname, '../../packages/browser-engine/src/index.ts'),
  '@intra/models': path.resolve(__dirname, '../../packages/models/src/index.ts'),
  '@intra/runtime': path.resolve(__dirname, '../../packages/runtime/src/index.ts'),
  '@intra/sdk': path.resolve(__dirname, '../../packages/sdk/src/index.ts'),
  '@intra/mcp': path.resolve(__dirname, '../../packages/mcp-server/src/index.ts'),
};

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          '@intra/permissions',
          '@intra/browser-engine',
          '@intra/models',
          '@intra/runtime',
          '@intra/sdk',
          '@intra/mcp',
        ],
      }),
    ],
    resolve: {
      alias: workspaceAliases,
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    plugins: [react()],
    resolve: {
      alias: {
        ...workspaceAliases,
        '@': path.resolve(__dirname, 'src/renderer'),
      },
    },
  },
});
