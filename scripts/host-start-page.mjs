// This listener uses its own ephemeral loopback port. Only the meeting server is tunneled.
import { createServer } from 'node:http';

export async function openHostStartPage() {
  let origin;
  let setupUrl;
  let entryUrl;
  let entered = false;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if ('http://' + req.headers.host !== origin) return res.writeHead(404).end();
    if (req.url !== '/' || req.method !== 'GET') return res.writeHead(404).end();
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'unsafe-inline'; form-action 'none'");
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const content = entryUrl
      ? '<p>' + (entered ? '主持人已进入，可以邀请同学。' : '会议已创建，等待主持人进入。') +
        '</p><a class="enter" rel="noreferrer" href="' + entryUrl + '">进入本次会议</a>'
      : setupUrl ? '<p>请先完成真实会议设置。</p><a target="_blank" rel="noreferrer" href="' + setupUrl + '">打开首次设置</a>'
        : '<p>正在准备会议。本机启动页会自动更新。</p>';
    res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      (!entryUrl ? '<meta http-equiv="refresh" content="2">' : '') +
      '<title>MathMeeting 主持人启动页</title><style>body{font:18px/1.6 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:1rem;color:#16283d}button,a{font:inherit}.enter{text-decoration:none;display:inline-block;background:#3044ab;color:white;padding:.55rem 1rem;border:0;border-radius:.4rem;cursor:pointer}</style>' +
      '<h1>主持人启动页</h1>' + content + '</html>');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    url: origin + '/',
    setup(url) { setupUrl = url; },
    ready(url) { entryUrl = url; },
    entered() { entered = true; },
    close() { server.close(); server.closeAllConnections(); },
  };
}
