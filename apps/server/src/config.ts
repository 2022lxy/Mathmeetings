import { resolve } from 'node:path';

export function readConfig(env: NodeJS.ProcessEnv) {
  const origin = new URL(env.APP_ORIGIN || 'http://localhost:3000');
  if (!['http:', 'https:'].includes(origin.protocol) || origin.href !== origin.origin + '/' ||
      (origin.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) {
    throw new Error('APP_ORIGIN 必须是 HTTPS 站点地址或回环 HTTP 地址');
  }
  const rawKey = env.MASTER_KEY ?? '';
  const key = /^[a-f\d]{64}$/i.test(rawKey) ? Buffer.from(rawKey, 'hex') : Buffer.from(rawKey, 'base64');
  if (key.length !== 32) throw new Error('MASTER_KEY 必须包含 32 字节随机密钥');
  const mode = env.RTC_MODE ?? 'mock';
  if (mode !== 'mock' && mode !== 'volcengine') throw new Error('RTC_MODE 应为 mock 或 volcengine');
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 无效');
  return {
    origin: origin.origin, secure: origin.protocol === 'https:', key, mode,
    host: env.HOST || '127.0.0.1', port, trustProxy: env.TRUST_PROXY === '1' ? 1 : false,
    allowUnverifiedHardStop: env.RTC_ALLOW_UNVERIFIED_HARD_STOP === 'true',
    databasePath: mode === 'mock' && (!env.DATABASE_PATH || resolve(env.DATABASE_PATH) === resolve('./data/mathmeeting.sqlite'))
      ? './data/mock.sqlite' : env.DATABASE_PATH || './data/mathmeeting.sqlite',
    webDist: resolve(env.WEB_DIST || 'apps/web/dist'),
    launchId: env.MATHMEETING_LAUNCH_ID,
    adminUsername: env.ADMIN_USERNAME?.trim() || 'admin',
    adminPassword: env.ADMIN_PASSWORD || '',
  } as const;
}

export type ServerConfig = ReturnType<typeof readConfig>;
