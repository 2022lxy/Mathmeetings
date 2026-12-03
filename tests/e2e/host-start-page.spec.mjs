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

test('keeps the local controls after a budget denial and requires a same-origin click', async ({ page }) => {
  const portal = await openHostStartPage();
  let attempts = 0;
  const state = {status:'两条线路均未连接', settled:true, public:'', async action(path) {
    if (path === '/retry') state.public = 'https://meeting.example';
    if (path === '/create') { attempts++; throw new Error('本地预算不足，剩余 6 人分钟'); }
  }};
  portal.manage(state);
  try {
    await page.goto(portal.url);
    await expect(page.getByRole('button', {name:/创建会议/})).toHaveCount(0);
    expect((await page.request.post(portal.url + 'retry', {headers:{origin:'https://other.example'}})).status()).toBe(403);
    await page.getByRole('button', {name:'重新连接公网隧道'}).click();
    await page.getByRole('button', {name:/创建会议/}).click();
    await expect(page.getByText(/剩余 6 人分钟/)).toBeVisible();
    await expect(page.getByRole('link', {name:'进入本次会议'})).toHaveCount(0);
    await expect(page.getByRole('button', {name:'核对本地预算'})).toBeVisible();
    expect(attempts).toBe(1);
  } finally { portal.close(); }
});
