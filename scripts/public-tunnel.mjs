import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const service = 'localhost.run';
const expectedHostKey = 'pG6qrBxubYfWa1Zadu/V0NUgjEDiBds/7e2xzte/QNM';

export function httpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/') {
    throw new Error('固定会议地址须为 HTTPS 域名，可附端口。');
  }
  return url.origin;
}

export async function temporaryTunnel(port, supervise, signal) {
  const scan = await promisify(execFile)('ssh-keyscan', ['-T', '5', '-t', 'ed25519', service], {
    encoding: 'utf8', timeout: 9000, windowsHide: true, signal,
  }).catch(error => ({ error, stdout: '' }));
  if (scan.error?.code === 'ENOENT') throw new Error('请在 Windows 启用 OpenSSH 客户端后重试。');
  const key = scan.stdout?.split(/\r?\n/).find((line) => {
    const [host, algorithm, encoded] = line.split(/\s+/);
    return host === service && algorithm === 'ssh-ed25519' && encoded &&
      createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('base64url')
        === expectedHostKey.replaceAll('/', '_').replaceAll('+', '-');
  });
  if (!key) throw new Error('无法验证 SSH 服务身份。请检查网络是否允许连接 localhost.run 的 22 端口。');

  const directory = mkdtempSync(join(tmpdir(), 'mathmeeting-ssh-'));
  try {
    writeFileSync(join(directory, 'known_hosts'), key + '\n', { mode: 0o600 });
    writeFileSync(join(directory, 'ssh_config'), '');
    const relay = supervise('ssh', [
      '-F', 'ssh_config', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'UserKnownHostsFile=known_hosts', '-o', 'GlobalKnownHostsFile=none',
      '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'PubkeyAuthentication=no',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=12',
      '-o', 'ServerAliveInterval=15', '-R', '80:127.0.0.1:' + port, 'nokey@' + service,
    ], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let address;
    let diagnostic = '';
    relay.child.once('error', (error) => { diagnostic = error.message; });
    for (const stream of [relay.child.stdout, relay.child.stderr]) {
      let output = '';
      stream.setEncoding('utf8').on('data', (chunk) => {
        output = (output + chunk).slice(-8192);
        const plain = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
        const lines = plain.split(/[\r\n]+/);
        diagnostic = lines.filter((line) => !/if you get|check the faq/i.test(line) && /denied|failed|error|closed|refused|reset|timed out|cannot|could not|bad configuration|not accessible/i.test(line)).at(-1)?.slice(0, 300) || diagnostic;
        address ??= plain.match(/https:\/\/[a-z0-9-]+\.lhr\.life(?=\/|[\s\x1b]|$)/i)?.[0];
        const assigned = plain.match(/(?:^|\s)([a-z0-9-]+(?:\.[a-z0-9-]+)+) tunneled with tls termination/i);
        if (!address && assigned) address = 'https://' + assigned[1];
      });
    }
    const cleaned = relay.completion.then(() => rmSync(directory, { recursive: true, force: true }));
    return {
      relay,
      cleaned,
      async origin() {
        const deadline = Date.now() + 30_000;
        while (relay.running && Date.now() < deadline) {
          if (address) return httpsOrigin(address);
          await delay(200);
        }
        const reason = diagnostic || (relay.running ? '等待 30 秒后仍未识别到会议网址。' : 'SSH 连接已经关闭，服务没有返回会议网址。');
        throw new Error('申请公网会议链接失败。' + reason);
      },
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
