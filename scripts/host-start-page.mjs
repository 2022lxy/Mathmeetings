// This listener uses its own ephemeral loopback port. Only the meeting server is tunneled.
import { createServer } from 'node:http';

export async function openHostStartPage() {
  let origin;
  let setupUrl;
  let entryUrl;
  let entered = false;
  let controls;
  let busy = false;
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if ('http://' + req.headers.host !== origin) return res.writeHead(404).end();
    if (controls && req.method === 'POST' && ['/create','/retry','/refresh'].includes(req.url)) {
      if (req.headers.origin !== origin) return res.writeHead(403).end();
      if (!busy) {
        busy = true;
        try {
          let body = '';
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 1024) throw new Error('表单过长。');
          }
          await controls.action(req.url, new URLSearchParams(body));
        } catch (error) { controls.error = error.message; }
        finally { busy = false; }
      }
      return res.writeHead(303, {location:'/'}).end();
    }
    if (req.url !== '/' || req.method !== 'GET') return res.writeHead(404).end();
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'unsafe-inline'; form-action 'self'");
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const panel = controls ? '<p>' + esc(controls.status) + '</p><p>' + esc(controls.error || '') + '</p>' +
      '<p>' + esc(controls.budget || '') + '</p><p>官方剩余额度未核实。</p>' +
      (controls.admin ? '<a rel="noreferrer" href="' + esc(controls.admin) + '">打开管理后台</a>' : '') +
      (controls.public ? '<p>系统公网入口：' + esc(controls.public) + '</p>' : '') +
      [['/refresh','核对本地预算'], ...(controls.public && !entryUrl ? [['/create','确认按上述设置创建会议']] : []),
        ...(!controls.public ? [['/retry','重新连接公网隧道']] : [])].map(([action,label]) =>
        '<form action="' + action + '" method="post">' + (action === '/create' && controls.plan ?
        '<label>本场人数（含主持人） <input required type="number" name="seats" min="2" max="100" value="' + esc(controls.plan.seats) + '"></label> ' +
        '<label>本场时长（分钟） <input required type="number" name="minutes" min="1" max="360" value="' + esc(controls.plan.minutes) + '"></label> ' : '') +
        '<button>' + label + '</button></form>').join('') : '';
    const content = entryUrl
      ? '<p>' + (entered ? '主持人已进入，可以邀请同学。' : '会议已创建，等待主持人进入。') +
        '</p><a class="enter" rel="noreferrer" href="' + esc(entryUrl) + '">进入本次会议</a>'
      : setupUrl ? '<p>请先完成真实会议设置。</p><a target="_blank" rel="noreferrer" href="' + setupUrl + '">打开首次设置</a>'
        : '<p>正在准备会议。本机启动页会自动更新。</p>';
    res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      (!entryUrl && (!controls?.settled || controls?.pendingEntry) ? '<meta http-equiv="refresh" content="2">' : '') +
      '<title>MathMeeting 主持人启动页</title><style>body{font:18px/1.6 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:1rem;color:#16283d}button,a{font:inherit}.enter{text-decoration:none;display:inline-block;background:#3044ab;color:white;padding:.55rem 1rem;border:0;border-radius:.4rem;cursor:pointer}</style>' +
      '<h1>主持人启动页</h1>' + (entryUrl || !controls ? content : '') + panel + '</html>');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    url: origin + '/',
    setup(url) { setupUrl = url; },
    manage(state) { controls = state; },
    ready(url) { entryUrl = url; },
    entered() { entered = true; },
    close() { server.close(); server.closeAllConnections(); },
  };
}
