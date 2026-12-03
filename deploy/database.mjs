import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, open, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';

const databasePath = resolve(process.env.DATABASE_PATH || (process.env.RTC_MODE === 'mock' ? 'data/mock.sqlite' : 'data/mathmeeting.sqlite'));

async function writeBackup() {
  const temporary = await mkdtemp(join(tmpdir(), 'mathmeeting-backup-'));
  const snapshot = join(temporary, 'snapshot.sqlite');
  try {
    const source = new DatabaseSync(databasePath, { readOnly: true, timeout: 5000 });
    try {
      await backup(source, snapshot);
    } finally {
      source.close();
    }
    await pipeline(createReadStream(snapshot), process.stdout);
  } finally {
    await rm(temporary, { force: true, recursive: true });
  }
}

async function validateSnapshot(snapshot) {
  const file = await open(snapshot, 'r');
  try {
    const header = Buffer.alloc(16);
    await file.read(header);
    if (!header.equals(Buffer.from('SQLite format 3\0'))) {
      throw new Error('备份不是 SQLite 数据库。');
    }
  } finally {
    await file.close();
  }
  const database = new DatabaseSync(snapshot, { readOnly: true, timeout: 5000 });
  try {
    const result = database.prepare('PRAGMA quick_check').all();
    if (result.length !== 1 || result[0].quick_check !== 'ok') {
      throw new Error('备份未通过 SQLite 完整性检查。');
    }
    const { count } = database.prepare(`
      SELECT count(*) AS count FROM sqlite_schema
      WHERE type = 'table' AND name IN ('accounts', 'meetings', 'rtc_apps')
    `).get();
    if (count !== 3) throw new Error('备份缺少 MathMeeting 核心数据表。');
  } finally {
    database.close();
  }
}

async function restoreBackup() {
  if (process.stdin.isTTY) {
    throw new Error('请通过标准输入提供备份文件。恢复前须停止应用。');
  }
  const temporary = await mkdtemp(join(dirname(databasePath), '.restore-'));
  const snapshot = join(temporary, 'snapshot.sqlite');
  try {
    await pipeline(process.stdin, createWriteStream(snapshot, { mode: 0o600 }));
    await validateSnapshot(snapshot);
    if (existsSync(databasePath)) {
      let database;
      try {
        database = new DatabaseSync(databasePath, { timeout: 5000 });
        if (database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy !== 0) {
          throw new Error('数据库仍在使用中，请先停止所有应用实例。');
        }
      } catch (error) {
        // A validated snapshot can replace a corrupt destination database.
        const sqliteCode = error.errcode & 0xff;
        if (sqliteCode !== 11 && sqliteCode !== 26) throw error;
      } finally {
        database?.close();
      }
    }
    await rm(databasePath + '-wal', { force: true });
    await rm(databasePath + '-shm', { force: true });
    await rename(snapshot, databasePath);
  } finally {
    await rm(temporary, { force: true, recursive: true });
  }
}

try {
  if (process.argv[2] === 'backup') {
    await writeBackup();
  } else if (process.argv[2] === 'restore') {
    await restoreBackup();
  } else {
    throw new Error('用法为 node deploy/database.mjs backup|restore。');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
