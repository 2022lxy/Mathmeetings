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

test('starts the 12-person three-hour room and enters it from one click', async ({ page }) => {
  const portal = await openHostStartPage();
  const destination = 'https://meeting.example/#host-entry=fixture';
  const attempts = [];
  const state = {status:'正在验证公网线路', settled:true, public:'', async action(path, form) {
    if (path === '/retry') state.public = 'https://meeting.example';
    if (path === '/create') {
      attempts.push(Object.fromEntries(form));
      state.pendingEntry = true;
      setTimeout(() => portal.ready(destination), 100);
    }
  }};
  portal.manage(state);
  try {
    await page.goto(portal.url);
    await expect(page.getByRole('button', {name:'开始并进入会议'})).toHaveCount(0);
    expect((await page.request.post(portal.url + 'retry', {headers:{origin:'https://other.example'}})).status()).toBe(403);
    await page.getByRole('button', {name:'重新连接公网隧道'}).click();
    await expect(page.getByRole('button', {name:/预算/})).toHaveCount(0);
    await page.route('https://meeting.example/**', route => route.fulfill({ contentType:'text/html', body:'<title>Meeting</title>' }));
    await page.getByRole('button', {name:'开始并进入会议'}).click();
    await expect(page).toHaveURL(destination);
    expect(attempts).toEqual([{seats:'12', minutes:'180'}]);
  } finally { portal.close(); }
});
