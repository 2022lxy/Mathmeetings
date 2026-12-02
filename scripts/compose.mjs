import { spawnSync } from 'node:child_process';
import { closeSync, linkSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
process.chdir(projectRoot);
const database = ['node', 'deploy/database.mjs'];

function docker(args, { input = 'inherit', output = 'inherit' } = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    stdio: [input, output, 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Docker 命令失败（退出码 ${result.status}）。`);
  return result.stdout?.trim();
}

function compose(args, options) {
  return docker(['compose', ...args], options);
}

function appContainer(all = false) {
  return compose(['ps', '-q', ...(all ? ['-a'] : []), 'app'], { output: 'pipe' });
}

function snapshotPath(prefix = 'mathmeeting') {
  return join('backups', `${prefix}-${new Date().toISOString().replaceAll(':', '-')}.sqlite`);
}

function saveBackup(filename) {
  const destination = resolve(filename || snapshotPath());
  const directory = dirname(destination);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(directory, '.backup-'));
  const staged = join(temporary, 'snapshot.sqlite');
  try {
    const output = openSync(staged, 'wx', 0o600);
    try {
      const command = appContainer()
        ? ['exec', '-T', 'app']
        : ['run', '--rm', '--no-deps', '-T', 'app'];
      compose([...command, ...database, 'backup'], { output });
    } finally {
      closeSync(output);
    }
    linkSync(staged, destination);
    console.log(`备份已保存至 ${destination}`);
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
}

function deploy(caddy, build = true) {
  const profiles = caddy ? ['--profile', 'caddy'] : [];
  const image = build ? ['--build'] : ['--no-build', '--pull', 'never'];
  const services = caddy ? ['app', 'caddy'] : ['app'];
  compose([...profiles, 'up', '-d', '--wait', ...image, ...services]);
}

function rollbackInfo() {
  const container = appContainer(true);
  if (!container || container.includes('\n')) throw new Error('需要一个已有的 MathMeeting 应用容器。');
  const info = docker([
    'inspect', '--format',
    '{{.Image}} {{.Config.Image}} {{index .Config.Labels "com.docker.compose.project"}}',
    container,
  ], { output: 'pipe' });
  const [id, target, project] = info.split(' ');
  return { id, target, previous: `mathmeeting-${project}:rollback` };
}

function restore(filename, rollback) {
  if (!filename) throw new Error('必须指定要恢复的 SQLite 备份文件。');
  const input = openSync(resolve(filename), 'r');
  try {
    const wasRunning = Boolean(appContainer());
    compose(['stop', 'app']);
    try {
      compose(['run', '--rm', '--no-deps', '-T', 'app', ...database, 'restore'], { input });
    } catch (error) {
      if (wasRunning) deploy(false, false);
      throw error;
    }
    if (rollback) docker(['image', 'tag', rollback.previous, rollback.target]);
    deploy(false, false);
  } finally {
    closeSync(input);
  }
}

try {
  const [action, option, ...remaining] = process.argv.slice(2);
  if (remaining.length) throw new Error('只能指定一个选项或备份路径。');
  if (action === 'deploy' || action === 'update') {
    if (option && option !== '--caddy') throw new Error('部署选项为 --caddy。');
    if (action === 'update') {
      const info = rollbackInfo();
      saveBackup(snapshotPath('pre-update'));
      docker(['image', 'tag', info.id, info.previous]);
      console.log(`更新前的镜像已保留为 ${info.previous}`);
    }
    deploy(option === '--caddy');
  } else if (action === 'backup') {
    saveBackup(option);
  } else if (action === 'restore') {
    restore(option);
  } else if (action === 'rollback') {
    const info = rollbackInfo();
    docker(['image', 'inspect', '--format', '{{.Id}}', info.previous], { output: 'pipe' });
    restore(option, info);
  } else {
    throw new Error('可用操作为 start、deploy [--caddy]、update [--caddy]、backup [路径]、restore 路径、rollback 路径。');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
