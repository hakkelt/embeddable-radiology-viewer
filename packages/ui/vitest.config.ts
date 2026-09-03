import { defineConfig } from 'vitest/config';

/**
 * Same split as @volview/core: `unit` for pure logic, `browser` (real
 * Chromium via Playwright) for anything touching the shadow DOM or
 * cornerstone. jsdom is never used — see the implementation plan's Tooling
 * section.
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
