import { expect, test } from '@playwright/test';

test('host admits a guest, exchanges chat, grants sharing, and ends the meeting', async ({ browser, page }) => {
  const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const guest = await guestContext.newPage();
  try {
    await page.goto('/');
    await page.getByRole('button', { name: '主持人控制台' }).click();
    await page.getByLabel('账号', { exact: true }).fill('test-host');
    await page.getByLabel('密码', { exact: true }).fill('test-only-password-19');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByLabel('会议名称').fill('数学公式共享验收');
    await page.getByLabel('会议密码', { exact: true }).fill('browser-mock-room');
    await page.getByLabel('启用等候室').check();
    await page.getByRole('button', { name: '创建会议', exact: true }).click();
    await page.getByRole('button', { name: '开始会议' }).click();
    await page.getByRole('button', { name: '进入会议' }).click();
    await expect(page.getByRole('heading', { name: '数学公式共享验收', level: 1 })).toBeVisible();
    const room = new URL(page.url()).searchParams.get('meeting');
    expect(room).toMatch(/^[a-f0-9]{32}$/);

    await guest.goto(new URL('/?meeting=' + room, page.url()).href);
    await guest.getByLabel('昵称', { exact: true }).fill('匿名参会者');
    await guest.getByLabel('会议密码').fill('browser-mock-room');
    await guest.getByRole('button', { name: '加入会议', exact: true }).click();
    await expect(guest.getByRole('heading', { name: '等候室' })).toBeVisible();
    const participant = page.getByRole('listitem').filter({ hasText: '匿名参会者' });
    await participant.getByRole('button', { name: '允许入会' }).click();
    await expect(guest.getByText('模拟模式', { exact: true })).toBeVisible();

    await guest.getByRole('button', { name: '举手', exact: true }).click();
    await expect(participant).toContainText('已举手');
    await guest.locator('.room-controls').getByRole('button', { name: '聊天' }).click();
    await guest.getByLabel('聊天消息').fill('请看第 3 页的交换图');
    await guest.getByRole('button', { name: '发送' }).click();
    await page.locator('.room-controls').getByRole('button', { name: '聊天' }).click();
    await expect(page.getByRole('log')).toContainText('请看第 3 页的交换图');

    await guest.reload();
    await expect(guest.getByText('模拟模式', { exact: true })).toBeVisible();
    await guest.getByRole('button', { name: '申请共享', exact: true }).click();
    await page.locator('.room-controls').getByRole('button', { name: '成员' }).click();
    await expect(participant).toContainText('申请共享');
    await participant.getByRole('button', { name: '授予共享' }).click();
    await guest.getByRole('button', { name: '共享屏幕' }).click();
    await expect(page.getByText('正在模拟屏幕共享')).toBeVisible();
    await expect(page.getByLabel('共享画面').getByText('报告人 · 匿名参会者')).toBeVisible();
    await participant.getByRole('button', { name: '撤销共享' }).click();
    await expect(guest.getByText('当前没有共享画面')).toBeVisible();

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: '结束会议', exact: true }).click();
    await expect(guest.getByText('会议已结束。')).toBeVisible();
  } finally {
    await guestContext.close();
  }
});

test('offers the configured console before asking for any password on a URL alias', async ({ page, baseURL }) => {
  const alias = new URL('/?page=host', baseURL);
  alias.hostname = 'localhost';
  await page.goto(alias.href);
  await expect(page.getByRole('link', { name: '打开正确的登录页' })).toHaveAttribute('href', baseURL + '/?page=host');
  await expect(page.getByLabel('密码', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: '打开正确的登录页' }).click();
  await expect(page.getByRole('heading', { name: '主持人登录' })).toBeVisible();
});
