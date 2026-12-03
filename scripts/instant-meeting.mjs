import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';

const settingsPath = 'data/instant-meeting.json';
const numberIn = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

export function savedMeeting() {
  if (!existsSync(settingsPath)) return null;
  const value = JSON.parse(readFileSync(settingsPath, 'utf8'));
  if (!value.appId || !numberIn(value.budget, 1, 8000) || !numberIn(value.minutes, 1, 360) || !numberIn(value.seats, 2, 100)) {
    throw new Error('一键会议设置损坏，请保留数据库并重新设置。');
  }
  return value;
}

export async function firstSetup(open, signal) {
  const secret = randomBytes(32).toString('hex');
  let complete;
  const result = new Promise((resolve, reject) => { complete = { resolve, reject }; });
  let origin;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // A no-referrer policy also hides Origin on native form POSTs in Chromium.
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    if ('http://' + req.headers.host !== origin || req.url !== '/' + secret) return res.writeHead(404).end();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method === 'GET') return res.end(readFileSync(new URL('instant-setup.html', import.meta.url)));
    if (req.method !== 'POST' || req.headers.origin !== origin) return res.writeHead(403).end();
    let body = '';
    try {
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) return res.writeHead(413).end();
      }
    } catch {
      return res.destroy();
    }
    const form = new URLSearchParams(body);
    const providerAppId = form.get('appId')?.trim();
    const appKey = form.get('key')?.trim();
    const seats = Number(form.get('seats')), minutes = Number(form.get('minutes')), budget = Number(form.get('budget'));
    if (!/^[a-z0-9]{24}$/i.test(providerAppId ?? '') || !appKey || appKey.length < 8 || appKey.length > 256 ||
        !numberIn(seats, 2, 100) || !numberIn(minutes, 1, 360) || !numberIn(budget, seats * (minutes + 1), 8000) || form.get('approved') !== 'on') {
      return res.writeHead(400).end('请点浏览器的返回按钮，检查应用信息和额度。预算至少应覆盖人数乘以（时长加一分钟），最高 8000 人分钟。');
    }
    res.end('已收到设置。请保留启动窗口，请回到本机启动页，核对预算后点击创建会议。');
    complete.resolve({ providerAppId, appKey, seats, minutes, budget });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const stop = () => complete.reject(new Error('已取消首次设置。'));
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    open(origin + '/' + secret);
    return await result;
  } finally {
    signal.removeEventListener('abort', stop);
    server.close();
    server.closeIdleConnections();
  }
}

export function enableRtc() {
  let content = readFileSync('.env', 'utf8');
  for (const [key, value] of Object.entries({ RTC_MODE: 'volcengine', RTC_ALLOW_UNVERIFIED_HARD_STOP: 'true' })) {
    const pattern = new RegExp('^' + key + '=.*$', 'gm');
    content = pattern.test(content) ? content.replace(pattern, key + '=' + value) : content + '\n' + key + '=' + value + '\n';
  }
  const temp = '.env.' + randomBytes(12).toString('hex');
  writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
  renameSync(temp, '.env');
}

const sessions = new WeakMap();

export function launcherApi(local, origin, config) {
  let staff = sessions.get(config);
  async function request(path, data, cookie = staff) {
    const response = await fetch(local + '/api/' + path, { method: data ? 'POST' : 'GET',
      redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
      body: data ? JSON.stringify(data) : undefined });
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(body.error || '一键会议请求失败。'), {status:response.status});
    return { ...body, cookie: response.headers.getSetCookie()[0]?.split(';')[0] };
  }
  return async (path, data, cookie) => {
    if (staff) {
      try { return await request(path, data, cookie); }
      catch (error) { if (error.status !== 401 || cookie !== undefined) throw error; }
    }
    staff = (await request('auth/login', {username:config.ADMIN_USERNAME, password:config.ADMIN_PASSWORD}, '')).cookie;
    sessions.set(config, staff);
    return request(path, data, cookie);
  };
}

export async function startInstant(local, origin, config, profile, setup, inspect = false) {
  const api = launcherApi(local, origin, config);
  if (setup) {
    const { apps } = await api('admin/apps');
    const existing = apps.find(a => a.providerAppId === setup.providerAppId);
    if (existing && (!existing.enabled || existing.allowOverage || existing.billing.budgetMinutes > setup.budget)) {
      throw new Error('现有 RTC 应用的授权或预算与本次确认不符。请在管理后台启用应用、关闭超额并核对安全预算。');
    }
    const app = existing ?? (await api('admin/apps', { name: '科研讨论班', owner: config.ADMIN_USERNAME,
      providerAppId: setup.providerAppId, appKey: setup.appKey, freeMinutes: setup.budget,
      budgetMinutes: setup.budget, warningMinutes: Math.floor(setup.budget * 0.8), allowOverage: false })).app;
    profile = { appId: app.id, seats: setup.seats, minutes: setup.minutes, budget: setup.budget };
    mkdirSync('data', { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(profile), { mode: 0o600, flag: 'wx' });
  }
  const { apps } = await api('admin/apps');
  const app = apps.find(a => a.id === profile.appId);
  if (inspect) {
    if (!app) throw new Error('当前启动设置对应的应用不存在。');
    const b = app.billing;
    return { profile, budget: [app.name, 'AppID ' + app.providerAppId, '真实 RTC', b.month + '（北京时间）',
      '配置免费额度 ' + b.freeMinutes, '月度安全预算 ' + b.budgetMinutes, '本地估计 ' + b.estimatedMinutes,
      '未到期授权 ' + b.outstandingGrantMinutes, '会议预留 ' + b.reservedMinutes,
      '本地可用 ' + b.availableMinutes + ' 人分钟', '计划 ' + profile.seats + ' 人 × ' + profile.minutes + ' 分钟'].join(' · ') };
  }
  if (!app?.enabled || app.providerAppId === 'mock' || app.allowOverage) {
    throw new Error('RTC 应用或安全预算已变更，请在管理后台核对。');
  }
  const { meeting } = await api('meetings', { name: '科研讨论班', appId: app.id,
    maxParticipants: profile.seats, durationMinutes: profile.minutes, waitingRoom: true, startImmediately: true, waitForHost: true });
  const path = 'meetings/' + meeting.id;
  try {
    const guest = await api(path + '/join', { nickname: '主持人' }, '');
    const memberId = guest.snapshot.self.id;
    await api(path + '/manage', { action: 'admit', memberId });
    await api(path + '/manage', { action: 'transfer', memberId });
    return { room: meeting.id, guestToken: guest.cookie.slice('mathmeeting_guest='.length) };
  } catch (error) {
    await api(path + '/end', {});
    throw error;
  }
}
