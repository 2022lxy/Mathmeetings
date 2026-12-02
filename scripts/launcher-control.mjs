import { createHash } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const id = createHash('sha256').update(windows ? root.toLowerCase() : root).digest('hex').slice(0, 24);
const endpoint = windows ? '\\\\.\\pipe\\mathmeeting-' + id
  : process.platform === 'linux' ? '\0mathmeeting-' + id : join(tmpdir(), 'mathmeeting-' + id + '.sock');

export async function openLauncherControl(stop) {
  const control = createServer((socket) => {
    socket.on('error', () => {});
    socket.setTimeout(2000, () => socket.destroy());
    socket.once('data', (data) => {
      if (data.toString() !== 'mathmeeting:stop\n') {
        socket.destroy();
        return;
      }
      socket.end('ok\n');
      stop();
    });
  });
  await new Promise((resolve, reject) => {
    control.once('error', (error) => reject(error.code === 'EADDRINUSE'
      ? new Error('这个项目已经启动。请使用原窗口，或先双击停止会议。')
      : error));
    control.listen(endpoint, resolve);
  });
  return () => control.close();
}

export function requestLauncherStop() {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint, () => socket.write('mathmeeting:stop\n'));
    socket.setTimeout(3000, () => socket.destroy(new Error('停止请求超时，请检查原启动窗口。')));
    socket.on('error', (error) => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) resolve(false);
      else reject(error);
    });
    socket.once('data', (data) => {
      socket.end();
      if (data.toString() === 'ok\n') resolve(true);
      else reject(new Error('未收到有效的停止回执。'));
    });
    socket.once('end', () => reject(new Error('停止连接提前关闭。')));
  });
}
