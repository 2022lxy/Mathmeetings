import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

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

function npm(args, failure) {
  if (windows) run(commandPrompt, ['/d', '/c', 'npm.cmd', ...args], failure);
  else run('npm', args, failure);
}

async function start() {
  if (!existsSync(configPath) && existsSync(databasePath)) {
    throw new Error('已有 Mock 数据库，但找不到 .env.mock。请找回原 .env.mock，或将 data/mock.sqlite 移到其他位置后重新启动。');
  }
  run(process.execPath, ['scripts/init.mjs', '--mock'], '无法生成 Mock 配置。');
  const config = parseEnv(readFileSync(configPath, 'utf8'));
  const port = Number(config.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('请在 .env.mock 中填写有效的 PORT，例如 PORT=3000。');
  }

  const host = '127.0.0.1';
  const url = `http://${host}:${port}`;
  // Keep another launcher from installing or rebuilding this copy while this one prepares it.
  const reservedPort = createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    reservedPort.once('error', (error) => {
      reject(error.code === 'EADDRINUSE'
        ? new Error(`端口 ${port} 已被占用。若 Mock 已经启动，请使用原窗口所显示的网址。也可以修改 .env.mock 的 PORT（如 3001）再试。`)
        : error);
    });
    reservedPort.listen(port, host, resolve);
  });
  try {
    const fingerprint = createHash('sha256')
      .update(readFileSync('package-lock.json'))
      .update(`${process.platform}/${process.arch}/${process.versions.node}`)
      .digest('hex');
    if (!existsSync(installStamp) || readFileSync(installStamp, 'utf8') !== fingerprint) {
      console.log('正在安装依赖，首次运行需要联网。');
      npm(['ci', '--include=dev', '--no-audit', '--no-fund'], '安装依赖失败。请检查上方的 npm 错误。');
      writeFileSync(installStamp, fingerprint);
    }
    console.log('正在构建网页。');
    npm(['run', 'build'], '网页构建失败。请检查上方的构建错误。');
  } finally {
    await new Promise((resolve) => reservedPort.close(resolve));
  }

  const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ...config,
      HOST: host,
      PORT: String(port),
      APP_ORIGIN: url,
      DATABASE_PATH: databasePath,
      WEB_DIST: 'apps/web/dist',
      RTC_MODE: 'mock',
      RTC_ALLOW_UNVERIFIED_HARD_STOP: 'false',
      TRUST_PROXY: '0',
    },
  });
  let exited = false;
  const completion = new Promise((resolve) => {
    server.once('exit', (code) => { exited = true; resolve(code); });
    server.once('error', () => { exited = true; resolve(1); });
  });
  let stopping = false;
  const stop = () => {
    stopping = true;
    if (!exited) server.kill();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  try {
    const deadline = Date.now() + 20_000;
    while (!exited && !stopping && Date.now() < deadline) {
      const health = await fetch(url + '/api/health', { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (health?.ok && !exited && !stopping) {
        const loginUrl = url + '/?page=host';
        console.log(`Mock 已启动，浏览器地址为 ${loginUrl}`);
        console.log('请用记事本打开 .env.mock，使用 ADMIN_USERNAME 和 ADMIN_PASSWORD 登录。');
        console.log('保留这个窗口以继续运行。按 Ctrl+C 停止。');
        if (windows) {
          const browser = spawn('explorer.exe', [loginUrl], { detached: true, stdio: 'ignore' });
          browser.on('error', () => console.log('请把上面的网址复制到浏览器打开。'));
          browser.unref();
        }
        if (await completion !== 0 && !stopping) throw new Error('Mock 服务意外退出。');
        return;
      }
      await delay(250);
    }
    if (!stopping) throw new Error('Mock 未能启动。请检查上方错误。');
  } finally {
    stop();
    await completion;
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

try {
  await start();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
