import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const name = process.argv.includes('--mock') ? '.env.mock' : '.env';
const path = new URL(name, root);
const template = await readFile(new URL('.env.example', root), 'utf8');

try {
  await writeFile(path, template
    .replace(/^MASTER_KEY=$/m, 'MASTER_KEY=' + randomBytes(32).toString('hex'))
    .replace(/^ADMIN_PASSWORD=$/m, 'ADMIN_PASSWORD=' + randomBytes(18).toString('base64url')),
  { mode: 0o600, flag: 'wx' });
  console.log(`已生成 ${name}，可在该文件内查看 ADMIN_USERNAME 和 ADMIN_PASSWORD。`);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log(`${name} 已存在，保留现有配置。`);
}
