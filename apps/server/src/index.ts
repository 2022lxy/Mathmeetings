import { pathToFileURL } from 'node:url';
import { buildApp } from './app.ts';
import { readConfig } from './config.ts';

export { buildApp, readConfig };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = readConfig(process.env);
    const managed = typeof process.send === 'function';
    const app = await buildApp(config, { finishRtcOnClose: managed });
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
      process.on('message', (message) => { if (message === 'mathmeeting:shutdown') shutdown(); });
    }
    const address = await app.listen({ host: config.host, port: config.port });
    process.stdout.write('MathMeeting ' + address + '\n');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : '启动失败') + '\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect?.();
  }
}
