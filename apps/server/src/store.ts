import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export class ApiError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

export const nowMs = () => Date.now();
export const randomId = () => randomBytes(16).toString('hex');
export const sessionToken = () => randomBytes(32).toString('base64url');
export const sessionHash = (token: string) => createHash('sha256').update(token).digest('hex');

type Role = 'admin' | 'host';
export type StaffRow = { id: string; username: string; pass_hash: string; role: Role; enabled: number };
export type SessionRow = { id: string; account_id: string | null; expires_at: number };
export type AppRow = {
  id: string; name: string; owner: string; enabled: number; is_default: number; updated_at: number;
  free_minutes: number; warning_minutes: number; budget_minutes: number; allow_overage: number;
  current_version_id: string; provider_app_id: string; mode: 'mock' | 'volcengine'; management_credentials: string | null;
};
export type AppVersion = { id: string; provider_app_id: string; encrypted_key: string | null; management_credentials: string | null };
export type MeetingRow = {
  id: string; name: string; creator_id: string; app_id: string; app_version_id: string;
  starts_at: number; duration_minutes: number; max_participants: number; pass_hash: string | null;
  waiting_room: number; allow_share_requests: number; state: 'scheduled' | 'live' | 'ended';
  started_at: number | null; ends_at: number | null; ended_at: number | null; locked: number;
  host_member_id: string | null; presenter_id: string | null; sharing: number;
};
export type MemberRow = {
  id: string; meeting_id: string; account_id: string | null; guest_id: string | null; nickname: string;
  status: 'active' | 'waiting' | 'left' | 'removed' | 'denied'; seen_at: number;
  hand_raised: number; share_requested: number; mute_revision: number;
};

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string, private readonly key: Buffer, mode?: 'mock' | 'volcengine') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, {timeout:5000});
    if (mode) {
      try {
        this.transaction(() => {
          const legacy = this.get("SELECT name FROM sqlite_master WHERE type='table' AND name='rtc_apps'");
          if (legacy && mode === 'mock' && this.get("SELECT id FROM rtc_apps WHERE mode='volcengine' LIMIT 1"))
            throw new Error('此数据库已有真实 RTC 应用。请为 Mock 选择独立数据库。');
          if (legacy && mode === 'volcengine' && this.get("SELECT id FROM rtc_apps WHERE mode='mock' LIMIT 1") &&
              !this.get("SELECT id FROM rtc_apps WHERE mode='volcengine' LIMIT 1"))
            throw new Error('此数据库保存的是 Mock 应用。请为真实会议选择独立数据库。');
          this.db.exec('CREATE TABLE IF NOT EXISTS database_mode (id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL)');
          this.run('INSERT OR IGNORE INTO database_mode VALUES (1,?)', mode);
          if (this.get<{mode:string}>('SELECT mode FROM database_mode WHERE id=1')?.mode !== mode)
            throw new Error('数据库与当前 RTC 模式不符。请核对数据库路径。');
        });
      } catch (error) {
        this.db.close();
        throw error;
      }
    }
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, pass_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','host')), enabled INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, account_id TEXT REFERENCES accounts(id),
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
      CREATE TABLE IF NOT EXISTS rtc_apps (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL, enabled INTEGER NOT NULL,
        is_default INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        free_minutes INTEGER NOT NULL, warning_minutes INTEGER NOT NULL, budget_minutes INTEGER NOT NULL,
        allow_overage INTEGER NOT NULL, current_version_id TEXT NOT NULL, mode TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_default_app ON rtc_apps(is_default) WHERE is_default = 1;
      CREATE TABLE IF NOT EXISTS rtc_app_versions (
        id TEXT PRIMARY KEY, rtc_app_id TEXT NOT NULL REFERENCES rtc_apps(id), provider_app_id TEXT NOT NULL,
        encrypted_key TEXT, management_credentials TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_hosts (
        app_id TEXT NOT NULL REFERENCES rtc_apps(id), host_id TEXT NOT NULL REFERENCES accounts(id),
        PRIMARY KEY(app_id, host_id)
      );
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, creator_id TEXT NOT NULL REFERENCES accounts(id),
        app_id TEXT NOT NULL REFERENCES rtc_apps(id), app_version_id TEXT NOT NULL REFERENCES rtc_app_versions(id),
        starts_at INTEGER NOT NULL, duration_minutes INTEGER NOT NULL, max_participants INTEGER NOT NULL,
        pass_hash TEXT, waiting_room INTEGER NOT NULL, allow_share_requests INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'scheduled', started_at INTEGER, ends_at INTEGER, ended_at INTEGER,
        locked INTEGER NOT NULL DEFAULT 0, host_member_id TEXT, presenter_id TEXT, sharing INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS meetings_state_ends ON meetings(state, ends_at);
      CREATE TABLE IF NOT EXISTS participants (
        id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meetings(id), account_id TEXT REFERENCES accounts(id),
        guest_id TEXT, nickname TEXT NOT NULL, status TEXT NOT NULL, seen_at INTEGER NOT NULL,
        hand_raised INTEGER NOT NULL DEFAULT 0, share_requested INTEGER NOT NULL DEFAULT 0, mute_revision INTEGER NOT NULL DEFAULT 0,
        UNIQUE(meeting_id, account_id), UNIQUE(meeting_id, guest_id),
        CHECK ((account_id IS NULL) <> (guest_id IS NULL))
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meetings(id), member_id TEXT NOT NULL REFERENCES participants(id),
        nickname TEXT NOT NULL, text TEXT NOT NULL, sent_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_meeting ON messages(meeting_id, id DESC);
      CREATE TABLE IF NOT EXISTS launcher_pending (room_id TEXT PRIMARY KEY REFERENCES meetings(id), deadline INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      INSERT OR IGNORE INTO settings(key,value) VALUES ('maxDurationMinutes',180);
    `);
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params);
  }

  transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  encrypt(value: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
  }

  decrypt(value: string, context: string): string {
    const bytes = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  }

  audit(actor: string, action: string, target: string, at = nowMs()) {
    this.run('INSERT INTO audit(actor, action, target, at) VALUES (?,?,?,?)', actor, action, target, at);
  }
}

const passwordCost = { N: 32768, r: 8, p: 3, maxmem: 40 * 1024 * 1024 };

async function derivePassword(password: string, salt: Buffer) {
  return await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, passwordCost, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const derived = await derivePassword(password, salt);
  return `v1:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string | null) {
  const [, salt, known] = (stored ?? `v1:${'00'.repeat(16)}:${'00'.repeat(32)}`).split(':');
  const hash = await derivePassword(password, Buffer.from(salt, 'hex'));
  return timingSafeEqual(hash, Buffer.from(known, 'hex')) && stored !== null;
}

export function object(input: unknown, optional = false): Record<string, unknown> {
  if (optional && input == null) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'INVALID_INPUT', '请求数据无效。');
  return input as Record<string, unknown>;
}

export function word(value: unknown, label: string, min: number, max: number, trim = true): string {
  if (typeof value !== 'string') throw new ApiError(400, 'INVALID_INPUT', `${label}格式无效。`);
  const result = trim ? value.trim() : value;
  if (result.length < min || result.length > max || (trim && /[\u0000-\u001F\u007F]/.test(result))) {
    throw new ApiError(400, 'INVALID_INPUT', `${label}长度应在 ${min} 至 ${max} 之间。`);
  }
  return result;
}

export function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ApiError(400, 'INVALID_INPUT', `${label}应当是 ${min} 至 ${max} 之间的整数。`);
  }
  return value;
}

export function checkbox(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new ApiError(400, 'INVALID_INPUT', `${label}必须是布尔值。`);
  return value;
}

export function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) {
    throw new ApiError(400, 'INVALID_INPUT', `${label}格式无效。`);
  }
  return value;
}
