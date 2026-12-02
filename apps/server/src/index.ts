import { pathToFileURL } from 'node:url';
import { buildApp } from './app.ts';
import { readConfig } from './config.ts';

export { buildApp, readConfig };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = readConfig(process.env);
    const app = await buildApp(config);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => void app.close().catch(() => { process.exitCode = 1; }));
    }
    const address = await app.listen({ host: config.host, port: config.port });
    process.stdout.write('MathMeeting ' + address + '\n');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : '启动失败') + '\n');
    process.exitCode = 1;
  }
}
