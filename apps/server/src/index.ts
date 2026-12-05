import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { buildApp } from './app.ts';
import { readConfig } from './config.ts';

export { buildApp, readConfig };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = readConfig(process.env);
    const managed = typeof process.send === 'function';
    let entry: { room: string; guestToken: string } | undefined;
    let ticket = '';
    let entered = false;
    const issueTicket = () => {
      ticket = randomBytes(32).toString('base64url');
      if (process.connected) process.send?.({ kind: 'host-ticket', ticket });
    };
    const instant = managed && process.env.MATHMEETING_INSTANT === '1';
    const localOrigin = config.origin;
    const app = await buildApp(config, {
      instantLauncher: instant,
      onMeetingEnded: instant ? room => {
        if (entry?.room !== room) return;
        entry = undefined;
        ticket = '';
        if (process.connected) process.send?.({kind:'room-ended', room});
      } : undefined,
      finishRtcOnClose: managed,
      consumeEntry: instant ? (submitted) => {
        if (!entry || ticket !== submitted) return;
        issueTicket();
        return entry;
      } : undefined,
      onHostSession: instant ? (room, guestToken) => {
        if (!entry || entered || room !== entry.room || entry.guestToken !== guestToken) return;
        entered = true;
        if (process.connected) process.send?.('host-entered');
      } : undefined,
    });
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      void app.close().catch(() => { process.exitCode = 1; }).finally(() => {
        if (process.connected) process.disconnect?.();
      });
    };
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, shutdown);
    }
    if (managed) {
      process.once('disconnect', shutdown);
      process.on('message', (message) => {
        if (message === 'mathmeeting:shutdown') return shutdown();
        if (instant && typeof message === 'object' && message && 'kind' in message && message.kind === 'route' && 'origin' in message && typeof message.origin === 'string') {
          const origin = new URL(message.origin);
          if (origin.origin === localOrigin || (origin.protocol === 'https:' && origin.origin === message.origin)) {
            Object.assign(config, { origin: origin.origin, secure: origin.protocol === 'https:' });
            process.send?.({kind:'route-ready', origin:origin.origin});
          }
        }
        if (instant && typeof message === 'object' && message && 'kind' in message && message.kind === 'forget-entry' &&
            'room' in message && entry?.room === message.room) {
          entry = undefined;
          ticket = '';
        }
        if (instant && !entry && typeof message === 'object' && message && 'kind' in message && message.kind === 'host-entry' &&
            'room' in message && typeof message.room === 'string' &&
            'guestToken' in message && typeof message.guestToken === 'string') {
          entry = { room: message.room, guestToken: message.guestToken };
          entered = false;
          const room = entry.room;
          issueTicket();
          setTimeout(() => {
            if (entered || closing || entry?.room !== room) return;
            entry = undefined;
            if (process.connected) process.send?.('host-timeout');
          }, 120000).unref();
        }
      });
    }
    const address = await app.listen({ host: config.host, port: config.port });
    process.stdout.write((managed ? '本机服务地址（主持人请使用启动页）：' : 'MathMeeting ') + address + '\n');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : '启动失败') + '\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect?.();
  }
}
