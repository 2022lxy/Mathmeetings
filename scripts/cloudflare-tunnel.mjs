import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Digests published with the pinned official release. Verify cached tools on every launch.
const version = '2026.11.2';
const builds = {
  'win32-x64': ['windows-amd64.exe', '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113'],
  'win32-arm64': ['windows-amd64.exe', '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113'],
  'win32-ia32': ['windows-386.exe', '272154d4b8a83a2a9bd55502ab27e721838c42772396751eb5a5fc4739c9f23a'],
  'linux-x64': ['linux-amd64', '56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf'],
};

async function verified(file, digest) {
  try {
    return createHash('sha256').update(await readFile(file)).digest('hex') === digest;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function cloudflareTunnel(port, supervise, signal) {
  const build = builds[process.platform + '-' + process.arch];
  if (!build) throw new Error('此系统暂无自动下载的备用线路工具。');
  const [platform, digest] = build;
  const directory = resolve('node_modules/.cache/mathmeeting', version);
  const name = 'cloudflared-' + platform;
  const file = join(directory, name);
  await mkdir(directory, { recursive: true });
  if (!await verified(file, digest)) {
    console.log('首次使用备用线路，正在从 GitHub 下载 Cloudflare 官方工具。');
    const partial = file + '.' + randomUUID();
    try {
      signal.throwIfAborted();
      const download = supervise(process.platform === 'win32' ? 'curl.exe' : 'curl', [
        '--disable', '--fail', '--silent', '--show-error', '--location', '--proto', '=https',
        '--proto-redir', '=https', '--max-time', '180', '--output', partial,
        'https://github.com/cloudflare/cloudflared/releases/download/' + version + '/' + name,
      ], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
      signal.addEventListener('abort', download.stop, { once: true });
      const code = await download.completion;
      signal.removeEventListener('abort', download.stop);
      signal.throwIfAborted();
      if (code !== 0) throw new Error('备用工具下载失败，请确认电脑可访问 GitHub 下载服务且已安装 curl。');
      if (!await verified(partial, digest)) throw new Error('备用工具文件校验失败，请再次启动以重新下载。');
      await rename(partial, file);
    } finally {
      await rm(partial, { force: true });
    }
  }
  if (process.platform !== 'win32') {
    await chmod(file, 0o700);
  }
  const config = join(directory, 'quick.yml');
  await writeFile(config, '{}\n');
  signal.throwIfAborted();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TUNNEL_/i.test(key)));
  const relay = supervise(file, ['tunnel', '--config', config, '--no-autoupdate', '--protocol', 'http2',
    '--url', 'http://127.0.0.1:' + port], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let address;
  let reason;
  relay.child.once('error', (error) => { reason = error.message; });
  for (const stream of [relay.child.stdout, relay.child.stderr]) {
    let buffer = '';
    stream.setEncoding('utf8').on('data', (chunk) => {
      buffer = (buffer + chunk).slice(-8192);
      address ??= buffer.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com(?=\s|$)/i)?.[0];
      const failure = buffer.split(/[\r\n]+/).filter(line => /\bERR\b|failed to request quick tunnel/i.test(line)).at(-1);
      if (failure) reason = failure.slice(-260);
    });
  }
  return {
    relay,
    get healthFailure() {
      return '备用网址未能连到本机。' + (reason || '请检查网络是否允许 Cloudflare 隧道使用出站 TCP 7844。');
    },
    async origin() {
      const deadline = Date.now() + 60_000;
      while (relay.running && Date.now() < deadline) {
        if (address) return address;
        await delay(200);
      }
      throw new Error('Cloudflare 未分配网址。' + (reason || '连接中断或等待超时。'));
    },
  };
}
