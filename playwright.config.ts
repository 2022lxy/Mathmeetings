import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:3198';
const database = mkdtempSync(join(tmpdir(), 'mathmeeting-e2e-'));
process.once('exit', () => rmSync(database, { recursive: true, force: true }));

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    baseURL: origin,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  },
  webServer: {
    command: 'node --import tsx apps/server/src/index.ts',
    url: origin + '/api/health',
    env: {
      HOST: '127.0.0.1', PORT: '3198', APP_ORIGIN: origin, RTC_MODE: 'mock',
      DATABASE_PATH: join(database, 'test.sqlite'),
      MASTER_KEY: randomBytes(32).toString('hex'),
      ADMIN_USERNAME: 'test-host', ADMIN_PASSWORD: 'test-only-password-19',
    },
    reuseExistingServer: false,
  },
});
