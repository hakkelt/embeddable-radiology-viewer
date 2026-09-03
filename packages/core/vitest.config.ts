import { defineConfig } from 'vitest/config';

/**
 * Two projects, per the implementation plan's Tooling section:
 * - unit: node environment, pure logic (SignalTransform, Prefetcher, VolumeCache, selectionKey).
 * - browser: real Chromium via Playwright provider, for anything touching cornerstone/WebGL.
 * jsdom is not used anywhere — it has no WebGL and no real canvas.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.browser.test.ts'],
        },
      },
      {
        test: {
          name: 'browser',
          include: ['src/**/*.browser.test.ts'],
          browser: {
            enabled: true,
            provider: 'playwright',
            headless: true,
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});
