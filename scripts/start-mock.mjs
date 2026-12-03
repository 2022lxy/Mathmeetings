import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { httpsOrigin, temporaryTunnel } from './public-tunnel.mjs';
import { openHostStartPage } from './host-start-page.mjs';
import { enableRtc, firstSetup, launcherApi, savedMeeting, startInstant } from './instant-meeting.mjs';
import { cloudflareTunnel } from './cloudflare-tunnel.mjs';
import { openLauncherControl, requestLauncherAction } from './launcher-control.mjs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));

const windows = process.platform === 'win32';
const commandPrompt = process.env.ComSpec || 'cmd.exe';
const configPath = '.env.mock';
const databasePath = 'data/mock.sqlite';
const installStamp = 'node_modules/.mathmeeting-mock-install';

function run(command, args, failure) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw new Error(failure + ' ' + result.error.message);
  if (result.status !== 0) throw new Error(failure);
}

async function npm(args, failure) {
  const task = supervise(windows ? commandPrompt : 'npm', windows ? ['/d', '/c', 'npm.cmd', ...args] : args, { stdio: 'inherit' });
  if (await task.completion !== 0) throw new Error(failure);
}

function tailnetAccess(localUrl) {
  const defaultExe = join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
  const executable = windows && existsSync(defaultExe) ? defaultExe : 'tailscale';
  const control = (...args) => {
    const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 5000 });
    if (result.error?.code === 'ENOENT') throw new Error('请安装 Tailscale 并连接后再启动 VPN 版。');
    if (result.status !== 0) throw new Error('无法读取 Tailscale 状态，请打开 Tailscale 并确认已连接。');
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw new Error('无法读取 Tailscale 状态，请更新 Tailscale 后重试。');
    }
  };
  const status = control('status', '--json');
  const name = status?.Self?.DNSName?.replace(/\.$/, '');
  if (status?.BackendState !== 'Running' || !/^[a-z0-9][a-z0-9.-]*\.ts\.net$/i.test(name ?? '')) {
    throw new Error('请先连接 Tailscale，并确认你的 Tailscale 网络已启用 MagicDNS。');
  }
  const serveConfig = control('serve', 'status', '--json');
  const port = 8443;
  const usesPort = (config) => config?.TCP?.[port] ||
    Object.keys(config?.Web ?? {}).some((address) => address.endsWith(':' + port)) ||
    Object.entries(config?.AllowFunnel ?? {}).some(([address, allowed]) => allowed && address.endsWith(':' + port));
  if (usesPort(serveConfig) || Object.values(serveConfig?.Foreground ?? {}).some(usesPort)) {
    throw new Error('Tailscale 的 8443 端口已有服务。请关闭旧的 VPN 会议窗口后重试。');
  }
  return {
    origin: new URL(`https://${name}:${port}`).origin,
    executable,
    args: ['serve', `--https=${port}`, localUrl],
  };
}

function supervise(command, args, options) {
  const child = spawn(command, args, options);
  let running = true;
  const completion = new Promise((resolve) => {
    child.once('exit', (code) => { running = false; resolve(code); });
    child.once('error', () => { running = false; resolve(1); });
  });
  return {
    child,
    get running() { return running; },
    completion,
    stop() {
      if (!running) return;
      if (child.connected) child.send('mathmeeting:shutdown', (error) => { if (error && running) child.kill(); });
      else child.kill();
    },
  };
}

async function healthy(origin, timeout, running, launchId) {
  const deadline = Date.now() + timeout;
  while (running() && Date.now() < deadline) {
    const response = await fetch(origin + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(4000) })
      .catch(() => null);
    const status = response?.ok && response.headers.get('x-mathmeeting-launch-id') === launchId
      ? await response.json().catch(() => null) : null;
    if (status?.ok === true && running()) return true;
    await delay(250);
  }
  return false;
}

async function checkSocket(origin, launchId) {
  const {default: WebSocket} = await import('ws');
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(origin.replace(/^https:/, 'wss:') + '/api/health/socket', {origin, handshakeTimeout:5000});
    const timer = setTimeout(() => socket.terminate(), 6000);
    socket.once('message', data => {
      if (data.toString() === launchId) resolve();
      socket.close();
    });
    socket.on('error', () => {});
    socket.once('close', () => {
      clearTimeout(timer);
      reject(new Error('公网 WebSocket 验证失败，请核对代理是否支持连接升级。'));
    });
  });
}

function openBrowser(url) {
  const browser = spawn(windows ? 'explorer.exe' : 'xdg-open', [url], { detached: true, stdio: 'ignore' });
  browser.on('error', () => console.error('无法自动打开浏览器。请检查系统的默认浏览器。'));
  browser.unref();
}

async function start() {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const instant = process.argv.includes('--instant');
  let page;
  let closeControl;
  if (instant && await requestLauncherAction('open')) return;
  try {
    closeControl = await openLauncherControl(stop, instant ? () => { if (page) openBrowser(page.url); } : undefined);
  } catch (error) {
    if (instant && ['EADDRINUSE', 'EACCES'].includes(error.code) && await requestLauncherAction('open')) {
      console.log('已请求重开本机主持人启动页，请保留原启动窗口。');
      return;
    }
    throw error;
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (instant) {
      page = await openHostStartPage();
      console.log('主持人本机启动页（可复制到这台电脑的浏览器）：' + page.url);
      openBrowser(page.url);
    }
    await runLauncher(controller.signal, page);
  } finally {
    page?.close();
    closeControl();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

async function runLauncher(signal, page) {
  const instant = Boolean(page);
  const online = instant || process.argv.includes('--public');
  let setup;
  let profile;
  if (instant) {
    profile = savedMeeting();
    if (!existsSync('.env') && (profile || existsSync('data/mathmeeting.sqlite'))) {
      throw new Error('已有真实会议数据，请先恢复同一份 .env。');
    }
    run(process.execPath, ['scripts/init.mjs'], '无法生成真实会议配置。');
    if (!profile) {
      console.log('正在打开首次设置页，请在主持人电脑的浏览器里完成设置。');
      setup = await firstSetup(page.setup, signal);
      page.setup(undefined);
      enableRtc();
    }
  }
  const configured = online && existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
  const real = configured.RTC_MODE === 'volcengine';
  if (instant && (!real || configured.RTC_ALLOW_UNVERIFIED_HARD_STOP !== 'true')) {
    throw new Error('真实 RTC 功能或试验授权已关闭。请核对 .env 的真实 RTC 配置。');
  }
  if (!real && !existsSync(configPath) && existsSync(databasePath)) {
    throw new Error('已有 Mock 数据库，但找不到 .env.mock。请找回原 .env.mock，或将 data/mock.sqlite 移到其他位置后重新启动。');
  }
  if (!real) run(process.execPath, ['scripts/init.mjs', '--mock'], '无法生成 Mock 配置。');
  const config = real ? configured : parseEnv(readFileSync(configPath, 'utf8'));
  const fixed = online && config.MEETING_FIXED_HTTPS_ORIGIN ? httpsOrigin(config.MEETING_FIXED_HTTPS_ORIGIN) : null;
  const port = Number(config.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('请在 .env.mock 中填写有效的 PORT，例如 PORT=3000。');
  }

  const host = '127.0.0.1';
  const url = `http://${host}:${port}`;
  const vpn = process.argv.includes('--tailscale') ? tailnetAccess(url) : null;
  let origin = fixed ?? vpn?.origin ?? url;
  // Keep another launcher from installing or rebuilding this copy while this one prepares it.
  const launchId = randomUUID();
  const reservedPort = createServer((request, response) => {
    if (request.url !== '/api/health') return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': 'application/json', 'x-mathmeeting-launch-id': launchId });
    response.end('{"ok":true}');
  });
  let server;
  let relay;
  let tunnel;
  let stopping = false;
  const running = () => !stopping && (server?.running ?? false) && (relay?.running ?? true);
  const stop = () => {
    stopping = true;
    server?.stop();
    relay?.stop();
  };
  signal.throwIfAborted();
  signal.addEventListener('abort', stop, { once: true });
  try {
    await new Promise((resolve, reject) => {
      reservedPort.once('error', (error) => {
        reject(error.code === 'EADDRINUSE'
          ? new Error('会议端口已被占用。请先关闭原来的启动窗口。')
          : error);
      });
      reservedPort.listen(port, host, resolve);
    });
    const fingerprint = createHash('sha256')
      .update(readFileSync('package-lock.json'))
      .update(`${process.platform}/${process.arch}/${process.versions.node}`)
      .digest('hex');
    if (!existsSync(installStamp) || readFileSync(installStamp, 'utf8') !== fingerprint) {
      console.log('正在安装依赖，首次运行需要联网。');
      await npm(['ci', '--include=dev', '--no-audit', '--no-fund'], '安装依赖失败。请检查上方的 npm 错误。');
      writeFileSync(installStamp, fingerprint);
    }
    console.log('正在构建网页。');
    if (stopping) return;
    await npm(['run', 'build'], '网页构建失败。请检查上方的构建错误。');
    if (stopping) return;
    if (online && !instant && !fixed) {
      console.log('正在申请临时 HTTPS 地址。');
      for (const openTunnel of [temporaryTunnel, cloudflareTunnel]) {
        try {
          tunnel = await openTunnel(port, supervise, signal);
          relay = tunnel.relay;
          if (stopping) return;
          origin = await tunnel.origin();
          if (!await healthy(origin, 45_000, () => !stopping && relay.running, launchId)) {
            throw new Error(tunnel.healthFailure || '已取得网址，但公网请求未能到达本机。');
          }
          break;
        } catch (error) {
          relay?.stop();
          await Promise.all([relay?.completion, tunnel?.cleaned]);
          relay = tunnel = undefined;
          if (stopping) return;
          if (openTunnel === cloudflareTunnel) throw new Error('备用线路失败。' + error.message);
          console.log('SSH 线路未就绪。' + error.message + '\n正在自动切换到 Cloudflare 备用线路，请保持窗口打开。');
        }
      }
    }
    if (stopping) return;
    await new Promise((resolve) => reservedPort.close(resolve));

    const dbFile = real ? config.DATABASE_PATH || 'data/mathmeeting.sqlite' : databasePath;
    if (real && existsSync(dbFile)) {
      const {DatabaseSync, backup} = await import('node:sqlite');
      mkdirSync('backups', {recursive:true, mode:0o700});
      const path = 'backups/before-start-' + launchId + '.sqlite';
      const db = new DatabaseSync(dbFile, {readOnly:true});
      try { await backup(db, path); } finally { db.close(); }
      console.log('数据库备份：' + path);
    }
    server = supervise(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: {
        ...process.env,
        ...config,
        HOST: host,
        PORT: String(port),
        APP_ORIGIN: instant ? url : origin,
        DATABASE_PATH: real ? config.DATABASE_PATH || 'data/mathmeeting.sqlite' : databasePath,
        WEB_DIST: 'apps/web/dist',
        RTC_MODE: real ? 'volcengine' : 'mock',
        RTC_ALLOW_UNVERIFIED_HARD_STOP: real ? config.RTC_ALLOW_UNVERIFIED_HARD_STOP ?? 'false' : 'false',
        TRUST_PROXY: '0',
        MATHMEETING_LAUNCH_ID: launchId,
        MATHMEETING_INSTANT: instant ? '1' : '0',
      },
    });
    if (!await healthy(url, 20_000, running, launchId)) {
      if (stopping) return;
      throw new Error('会议服务未能启动。请检查上方错误。');
    }
    if (vpn) {
      console.log('正在启动 Tailscale 私有 HTTPS。首次使用时，请按 Tailscale 的提示开启 HTTPS。');
      // Foreground Serve is tied to this child process and does not persist on exit.
      relay = supervise(vpn.executable, vpn.args, { stdio: 'inherit' });
      if (!await healthy(origin, 180_000, running, launchId)) {
        if (stopping) return;
        throw new Error('暂时无法打开 Tailscale 会议地址。请检查上方提示，并确认 MagicDNS 和 HTTPS 已启用。');
      }
    }
    if (online && !instant && !await healthy(origin, 35_000, running, launchId)) {
      if (stopping) return;
      throw new Error('HTTPS 会议地址检查失败，请检查网络或反向代理。');
    }
    if (instant) {
      let entry, ticket, joined = false;
      const state = { status:'正在验证公网线路。', admin:url + '/?page=admin', public:'', settled:false };
      page.manage(state);
      const setRoute = address => new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('后端未确认访问地址。')), 5000);
        function finish(error) {
          clearTimeout(timer);
          server.child.off('message', ack);
          error ? reject(error) : resolve();
        }
        function ack(msg) { if (msg?.kind === 'route-ready' && msg.origin === address) finish(); }
        server.child.on('message', ack);
        server.child.send({kind:'route', origin:address}, err => { if (err) finish(err); });
      });
      async function inspect() {
        const result = await startInstant(url, origin, config, profile, setup, true);
        profile = result.profile;
        setup = undefined;
        state.budget = result.budget;
        state.plan = profile;
      }
      async function cancelWaiting() {
        if (!entry || joined) return;
        const room = entry.room;
        await launcherApi(url, origin, config)('meetings/' + room + '/end', {});
        server.child.send({kind:'forget-entry',room});
        entry = ticket = undefined;
        page.ready(undefined);
        state.status = '本次会议已结束，请重新双击开始会议。';
        console.log(state.status);
      }
      async function connect() {
        state.settled = false;
        const errors = [];
        for (const open of fixed ? [null] : [temporaryTunnel, cloudflareTunnel]) {
          const label = !open ? '固定 HTTPS' : open === temporaryTunnel ? 'SSH' : 'Cloudflare';
          try {
            if (open) {
              tunnel = await open(port, supervise, signal);
              relay = tunnel.relay;
            }
            const address = fixed || await tunnel.origin();
            if (!await healthy(address, 45000, () => !stopping && server.running && (!relay || relay.running), launchId))
              throw new Error(tunnel?.healthFailure || '公网健康检查未到达本次后端。');
            const me = await fetch(address + '/api/auth/me', {redirect:'error', signal:AbortSignal.timeout(5000)});
            if (!me.ok || (await me.json()).origin !== url) throw new Error('公网业务接口验证失败。');
            await setRoute(address);
            try { await checkSocket(address, launchId); }
            catch (error) { await setRoute(url); throw error; }
            origin = state.public = address;
            state.admin = address + '/?page=admin';
            state.status = label + ' 已验证。请核对预算后创建会议。';
            state.error = '';
            if (entry && ticket) page.ready(origin + '/#host-entry=' + ticket);
            console.log(state.status + ' 系统公网入口：' + address);
            relay?.completion.then(async () => {
              if (stopping || state.public !== address) return;
              state.public = '';
              page.ready(undefined);
              state.admin = url + '/?page=admin';
              state.status = label + ' 已断开，请重新连接。';
              try { await setRoute(url); origin = url; await cancelWaiting(); } catch (error) { state.error = error.message; }
            });
            break;
          } catch (error) {
            errors.push(label + '：' + error.message);
            console.log(errors.at(-1));
            relay?.stop();
            await Promise.all([relay?.completion, tunnel?.cleaned]);
            relay = tunnel = undefined;
            if (stopping) return;
          }
        }
        if (!state.public) state.status = errors.join('；') + '。本机管理页面仍可访问。';
        state.settled = true;
      }
      server.child.on('message', message => {
        if (message?.kind === 'host-ticket') {
          state.pendingEntry = false;
          ticket = message.ticket;
          if (state.public) page.ready(origin + '/#host-entry=' + ticket);
        }
        if (message === 'host-entered') {
          joined = true;
          page.entered();
          console.log('主持人已进入，可以邀请同学。学生邀请链接：' + origin + '/?meeting=' + entry.room);
        }
        if (message === 'host-timeout') void cancelWaiting().catch(error => { state.error = error.message; });
      });
      let connecting = true;
      state.action = async (action, form) => {
        if (connecting) return;
        state.error = '';
        if (action === '/retry' && !state.public) {
          connecting = true;
          try { await connect(); } finally { connecting = false; }
        }
        await inspect();
        if (action === '/create' && state.public && !entry) {
          const seats = Number(form.get('seats') ?? profile.seats);
          const minutes = Number(form.get('minutes') ?? profile.minutes);
          if (!Number.isInteger(seats) || seats < 2 || seats > 100 || !Number.isInteger(minutes) || minutes < 1 || minutes > 360)
            throw new Error('请核对人数和时长。');
          if (!await healthy(origin, 6000, running, launchId)) {
            relay?.stop();
            if (!relay) {
              state.public = '';
              state.admin = url + '/?page=admin';
              await setRoute(url);
              origin = url;
            }
            throw new Error('公网复查失败。请重新连接后再创建会议。');
          }
          entry = await startInstant(url, origin, config, {...profile, seats, minutes});
          state.pendingEntry = true;
          state.status = '会议已创建，等待主持人进入。';
          console.log(state.status);
          server.child.send({...entry, kind:'host-entry'});
        }
      };
      origin = url;
      try { await inspect(); } catch (error) { state.budget = error.message; }
      try { await connect(); } finally { connecting = false; }
      await server.completion;
      return;
    } else {
      const loginUrl = origin + '/?page=host';
      console.log(`会议服务已启动，浏览器地址为 ${loginUrl}`);
      console.log(real ? '请使用原有主持人账号登录。' : '请用记事本打开 .env.mock，使用 ADMIN_USERNAME 和 ADMIN_PASSWORD 登录。');
      if (vpn) console.log('登录后在主持人控制台复制邀请链接，发给有权访问这台电脑的 Tailscale 同学。');
      if (windows) openBrowser(loginUrl);
    }
    console.log('保留这个窗口以继续运行。按 Ctrl+C 停止。');
    const exitCode = await Promise.race([server.completion, relay?.completion ?? server.completion]);
    if (!stopping && (relay || exitCode !== 0)) throw new Error('会议服务或隧道已退出。');
  } finally {
    stop();
    reservedPort.close();
    signal.removeEventListener('abort', stop);
    await Promise.all([server?.completion, relay?.completion, tunnel?.cleaned]);
  }
}

try {
  if (process.argv.includes('--stop')) {
    console.log(await requestLauncherAction('stop') ? '已发送停止请求。' : '这个项目没有正在运行的一键启动服务。');
  } else {
    await start();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
