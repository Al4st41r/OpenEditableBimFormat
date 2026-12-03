/**
 * Vitest config for the AI palette live evaluation (#246): `npm run ai-eval`. It reuses vite.config.js (the ?raw and
 * import.meta.glob transforms the palette needs) but runs only scripts/ai-eval/**\/*.eval.js, so `npm test` never
 * starts it. See scripts/ai-eval/run.eval.js for the options.
 */
import { defineConfig } from 'vitest/config';
import base from './vite.config.js';

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['scripts/ai-eval/**/*.eval.js'],
    testTimeout: 24 * 60 * 60 * 1000,
    fileParallelism: false,
    silent: false,
    reporters: ['default'],
  },
});
