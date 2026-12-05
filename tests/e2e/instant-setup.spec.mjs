import { test, expect } from '@playwright/test';
import { firstSetup } from '../../scripts/instant-meeting.mjs';

test('submits the local RTC setup form from a browser', async ({ page }) => {
  const stop = new AbortController();
  const opened = Promise.withResolvers();
  const settings = firstSetup(opened.resolve, stop.signal);
  try {
    const url = await opened.promise;
    const foreign = await page.request.post(url, { headers: { origin: 'https://example.org' }, form: { budget: '8' } });
    expect(foreign.status()).toBe(403);
    await page.goto(url);
    await page.getByLabel('AppID', { exact: true }).fill('a'.repeat(24));
    await page.getByLabel('RTC AppKey').fill('test-only-key');
    await expect(page.getByText(/每场最多 12 人/)).toBeVisible();
    await page.getByRole('checkbox').check();
    const submitted = page.waitForResponse(response => response.url() === url && response.request().method() === 'POST');
    await page.getByRole('button', { name: '保存设置并返回启动页' }).click();
    const response = await submitted;
    expect(response.status()).toBe(200);
    await expect(page.getByText('已收到设置。', { exact: false })).toBeVisible();
    await expect(settings).resolves.toMatchObject({ providerAppId: 'a'.repeat(24), appKey: 'test-only-key' });
  } finally {
    stop.abort();
    await settings.catch(() => {});
  }
});
