import { expect, test } from '@playwright/test';
import { openHostStartPage } from '../../scripts/host-start-page.mjs';

test('local host button opens the configured HTTPS origin with its one-time fragment', async ({ page }) => {
  const portal = await openHostStartPage();
  try {
    const destination = 'https://meeting.example/#host-entry=fixture';
    portal.ready(destination);
    expect((await page.request.post(portal.url + 'enter', { headers: { origin: 'https://other.example' } })).status()).toBe(404);
    expect((await page.request.get(portal.url, { headers: { host: 'other.example' } })).status()).toBe(404);
    await page.route('https://meeting.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Meeting</title>' }));
    await page.goto(portal.url);
    await page.getByRole('link', { name: '进入本次会议' }).click();
    await expect(page).toHaveURL(destination);
  } finally {
    portal.close();
  }
});
