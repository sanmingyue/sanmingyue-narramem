import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@narramem/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@narramem/vars-core': path.resolve(__dirname, 'packages/vars-core/src/index.ts'),
      '@narramem/world-core': path.resolve(__dirname, 'packages/world-core/src/index.ts'),
      '@narramem/prompt-core': path.resolve(__dirname, 'packages/prompt-core/src/index.ts'),
      '@narramem/scribe-core': path.resolve(__dirname, 'packages/scribe-core/src/index.ts'),
      '@narramem/writer-core': path.resolve(__dirname, 'packages/writer-core/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/**/*.test.ts', 'server-plugin/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 15000,
  },
});
