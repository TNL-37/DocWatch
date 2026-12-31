import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'src/lib/digestFormatter.ts',
        'src/lib/fileParser.ts',
        'src/lib/format.ts',
        'src/lib/ignoreRules.ts',
        'src/lib/shareLink.ts',
        'src/lib/syncHealth.ts',
        'src/lib/time.ts',
        'src/lib/visualMeta.ts'
      ],
      thresholds: {
        statements: 75,
        branches: 65,
        functions: 90,
        lines: 75
      }
    }
  }
});
