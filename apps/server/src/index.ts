import { pathToFileURL } from 'node:url';
import { buildApp } from './app.ts';
import { readConfig } from './config.ts';

export { buildApp, readConfig };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = readConfig(process.env);
    const managed = typeof process.send === 'function';
    let entry: { ticket: string; room: string; guestToken: string; until: number } | undefined;
    const instant = managed && process.env.MATHMEETING_INSTANT === '1';
    const app = await buildApp(config, {
      finishRtcOnClose: managed,
      consumeEntry: instant ? (ticket) => {
        if (!entry || entry.ticket !== ticket || entry.until < Date.now()) return;
        const claimed = entry;
        entry = undefined;
        return claimed;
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
        if (instant && typeof message === 'object' && message && 'kind' in message && message.kind === 'host-entry' &&
            'ticket' in message && typeof message.ticket === 'string' && 'room' in message && typeof message.room === 'string' &&
            'guestToken' in message && typeof message.guestToken === 'string') {
          const pending = { ticket: message.ticket, room: message.room, guestToken: message.guestToken, until: Date.now() + 120000 };
          entry = pending;
          setTimeout(() => {
            if (entry !== pending) return;
            console.error('主持人入口在两分钟内无人打开，正在结束本次会议。');
            shutdown();
          }, 120000).unref();
        }
      });
    }
    const address = await app.listen({ host: config.host, port: config.port });
    process.stdout.write('MathMeeting ' + address + '\n');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : '启动失败') + '\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect?.();
  }
}
