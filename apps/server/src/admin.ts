import { backup } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Account, AuditEvent, Host, RtcApp } from '../../../packages/shared/src/index.ts';
import type { BillingGuard } from '../../../packages/billing/src/index.ts';
import type { ManagementCredentials } from '../../../packages/rtc-provider/management.ts';
import type { ServerConfig } from './config.ts';
import { ApiError, type AppRow, type AppVersion, type StaffRow, Store, checkbox, hashPassword, identifier, integer, nowMs, object, randomId, word } from './store.ts';

function username(input: unknown) {
  const name = word(input, '账号', 2, 48);
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new ApiError(400, 'INVALID_USERNAME', '账号仅支持字母、数字、句点、下划线和连字符。');
  return name;
}

export const accountDTO = (row: StaffRow): Account => ({ id: row.id, username: row.username, role: row.role });
const hostDTO = (row: StaffRow): Host => ({ ...accountDTO(row), enabled: Boolean(row.enabled) });

export class AdminService {
  constructor(private readonly store: Store, private readonly config: ServerConfig, private readonly billing: BillingGuard) {}

  async seed() {
    if (!this.store.get("SELECT id FROM accounts WHERE role = 'admin'")) {
      const name = username(this.config.adminUsername);
      const password = word(this.config.adminPassword, '初始管理员密码', 12, 128, false);
      const hash = await hashPassword(password);
      this.store.transaction(() => {
        if (this.store.get("SELECT id FROM accounts WHERE role = 'admin'")) return;
        this.store.run("INSERT INTO accounts VALUES (?,?,?,'admin',1)", randomId(), name, hash);
      });
    }
    if (this.config.mode === 'mock' && !this.store.get("SELECT id FROM rtc_apps WHERE mode = 'mock'")) {
      this.store.transaction(() => {
        if (this.store.get("SELECT id FROM rtc_apps WHERE mode = 'mock'")) return;
        const id = randomId();
        const version = randomId();
        const now = nowMs();
        const defaultApp = this.store.get('SELECT id FROM rtc_apps WHERE is_default = 1');
        this.store.run("INSERT INTO rtc_apps VALUES (?,?,?,1,?,?,10000,7000,8000,0,?,'mock')",
          id, '模拟 RTC 应用', 'MathMeeting', Number(!defaultApp), now, version);
        this.store.run("INSERT INTO rtc_app_versions VALUES (?,?,'mock',NULL,NULL,?)", version, id, now);
      });
    }
  }

  app(id: string) {
    return this.store.get<AppRow>(`
      SELECT a.*, v.provider_app_id, v.management_credentials FROM rtc_apps a
        JOIN rtc_app_versions v ON a.current_version_id = v.id WHERE a.id = ?
    `, id);
  }

  version(id: string) {
    const row = this.store.get<AppVersion>('SELECT * FROM rtc_app_versions WHERE id = ?', id);
    if (!row) throw new ApiError(503, 'RTC_UNAVAILABLE', '会议的 RTC 应用版本不可用。');
    return row;
  }

  private expiredReservations(appId: string, now: number) {
    return this.store.all<{meetingId: string}>(`
      SELECT r.meetingId FROM billing_reservations r JOIN meetings m ON m.id=r.meetingId
      WHERE r.appId=? AND r.closedAt IS NULL AND m.state='ended'
      AND NOT EXISTS (SELECT 1 FROM billing_exposures e WHERE e.meetingId=r.meetingId AND e.endsAt>?)
    `, appId, now);
  }

  async repairReservations(actor: Account, appId: string, body: unknown) {
    if (object(body).confirm !== true) throw new ApiError(400, 'CONFIRM_REQUIRED', '请确认修复已结束且所有授权均已到期的会议。');
    if (!this.expiredReservations(appId, nowMs()).length) return { count: 0 };
    const directory = join(dirname(this.config.databasePath), 'backups');
    mkdirSync(directory, {recursive:true, mode:0o700});
    const snapshot = join(directory, 'before-repair-' + randomId() + '.sqlite');
    await backup(this.store.db, snapshot);
    return this.store.transaction(() => {
      const now = nowMs();
      const rows = this.expiredReservations(appId, now);
      for (const row of rows) {
        this.billing.release(row.meetingId, now);
        this.store.audit(actor.username, 'budget.release_invalid', row.meetingId, now);
      }
      return {count:rows.length};
    });
  }

  private dto(row: AppRow, admin: boolean): RtcApp {
    const now = nowMs();
    const repairable = new Set(admin ? this.expiredReservations(row.id, now).map(row => row.meetingId) : []);
    return {
      id: row.id, name: row.name, providerAppId: row.provider_app_id, owner: row.owner,
      enabled: Boolean(row.enabled), isDefault: Boolean(row.is_default), updatedAt: row.updated_at,
      allowOverage: Boolean(row.allow_overage), managementConfigured: Boolean(row.management_credentials),
      mode: row.mode,
      repairableCount: admin ? repairable.size : undefined,
      lastSync: this.store.get<{at:number}>('SELECT at FROM rtc_usage_success WHERE provider_app_id=?', row.provider_app_id)?.at ?? null,
      billing: this.billing.summary(row.id, now, repairable),
      ...(admin && { hostIds: this.store.all<{ host_id: string }>(
        'SELECT host_id FROM app_hosts WHERE app_id = ? ORDER BY host_id', row.id).map(({ host_id }) => host_id) }),
    };
  }

  apps(account: Account, includeOtherModes = false) {
    return this.store.all<AppRow>(`
      SELECT a.*, v.provider_app_id, v.management_credentials FROM rtc_apps a
        JOIN rtc_app_versions v ON a.current_version_id = v.id
      WHERE (? = 'admin' OR (a.enabled = 1 AND (a.mode = 'mock' OR EXISTS (
        SELECT 1 FROM app_hosts h WHERE h.app_id = a.id AND h.host_id = ?))))
      ORDER BY a.is_default DESC, a.name
    `, account.role, account.id).filter((row) => includeOtherModes || row.mode === this.config.mode)
      .map((row) => this.dto(row, account.role === 'admin'));
  }

  permittedApp(account: Account, id?: string) {
    const matched = this.apps(account).filter((app) => app.enabled && (id === undefined || app.id === id));
    for (const candidate of matched) {
      const row = this.app(candidate.id);
      if (row?.mode === this.config.mode) return row;
    }
    throw new ApiError(409, 'NO_RTC_APP', '当前没有可用且已授权的 RTC 应用。');
  }

  upsert(account: Account, body: unknown, id?: string) {
    const input = object(body);
    const prior = id ? this.app(id) : undefined;
    if (id && !prior) throw new ApiError(404, 'APP_NOT_FOUND', 'RTC 应用不存在。');
    const mode = prior?.mode ?? (input.providerAppId === 'mock' && this.config.mode === 'mock' ? 'mock' : 'volcengine');
    if (mode !== this.config.mode) throw new ApiError(409, 'RTC_MODE_MISMATCH', '请在对应 RTC 模式的独立管理后台配置应用。');
    const name = word(input.name ?? prior?.name, 'RTC 应用名称', 1, 100);
    const owner = word(input.owner ?? prior?.owner, '应用授权人', 1, 100);
    const providerAppId = word(input.providerAppId ?? prior?.provider_app_id, 'AppID', 1, 64);
    if ((mode === 'volcengine' && !/^[a-z0-9]{24}$/i.test(providerAppId)) || (mode === 'mock' && providerAppId !== 'mock')) {
      throw new ApiError(400, 'INVALID_RTC_APP_ID', 'RTC AppID 格式无效。');
    }
    if (prior && providerAppId !== prior.provider_app_id) {
      throw new ApiError(409, 'RTC_APP_ID_IMMUTABLE', '更换 AppID 请创建新应用。现有应用继续保留原用量及会议记录。');
    }
    const enabled = checkbox(input.enabled ?? Boolean(prior?.enabled ?? 1), '启用');
    const isDefault = checkbox(input.isDefault ?? (enabled && Boolean(prior?.is_default)), '默认应用');
    if (isDefault && !enabled) throw new ApiError(400, 'INVALID_DEFAULT_APP', '设为默认的 RTC 应用必须已启用。');
    const free = integer(input.freeMinutes ?? prior?.free_minutes ?? 10000, '参考免费分钟', 0, 10000000);
    const warning = integer(input.warningMinutes ?? prior?.warning_minutes ?? 7000, '预警分钟', 0, 10000000);
    const budget = integer(input.budgetMinutes ?? prior?.budget_minutes ?? 8000, '安全预算分钟', 0, 10000000);
    const overage = checkbox(input.allowOverage ?? Boolean(prior?.allow_overage), '允许超出免费额度');
    if (warning > budget || (!overage && budget > free)) throw new ApiError(400, 'INVALID_BUDGET', '请检查预警、预算和免费额度之间的关系。');
    if ((overage && !prior?.allow_overage || budget > (prior?.budget_minutes ?? 8000) || free > (prior?.free_minutes ?? 10000)) &&
        input.confirmBudget !== true) {
      throw new ApiError(409, 'BUDGET_CONFIRMATION_REQUIRED', '放宽费用限制需要明确确认。');
    }
    const appKey = input.appKey === undefined || input.appKey === '' ? undefined : word(input.appKey, 'AppKey', 8, 256, false);
    if (mode === 'volcengine' && !prior && !appKey) {
      throw new ApiError(400, 'RTC_KEY_REQUIRED', '添加或更换 AppID 时需要 AppKey。');
    }
    let management: ManagementCredentials | null | undefined;
    if (input.managementCredentials === null) {
      management = null;
    } else if (input.managementCredentials !== undefined) {
      const credentials = object(input.managementCredentials);
      management = {
        accessKeyId: word(credentials.accessKeyId, 'Access Key ID', 8, 256),
        secretAccessKey: word(credentials.secretAccessKey, 'Secret Access Key', 8, 256, false),
        ...(credentials.sessionToken ? { sessionToken: word(credentials.sessionToken, '会话 Token', 8, 4096, false) } : {}),
      };
    }
    const hosts = input.hostIds;
    if (hosts !== undefined && (!Array.isArray(hosts) || hosts.length > 200)) {
      throw new ApiError(400, 'INVALID_HOSTS', '主持人授权列表无效。');
    }
    const hostIds = Array.isArray(hosts) ? [...new Set(hosts.map((host) => identifier(host, '主持人 ID')))] : undefined;
    const appId = id ?? randomId();
    return this.store.transaction(() => {
      const duplicate = this.store.get('SELECT id FROM rtc_app_versions WHERE provider_app_id = ? AND rtc_app_id <> ?', providerAppId, appId);
      if (duplicate) throw new ApiError(409, 'DUPLICATE_RTC_APP_ID', '此 AppID 已用于其他 RTC 应用的预算。');
      const newVersion = !prior || appKey !== undefined || management !== undefined;
      const versionId = newVersion ? randomId() : prior.current_version_id;
      const now = nowMs();
      if (isDefault) this.store.run('UPDATE rtc_apps SET is_default = 0 WHERE is_default = 1 AND id <> ?', appId);
      this.store.run(`INSERT INTO rtc_apps VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, owner=excluded.owner, enabled=excluded.enabled,
          is_default=excluded.is_default, updated_at=excluded.updated_at, free_minutes=excluded.free_minutes,
          warning_minutes=excluded.warning_minutes, budget_minutes=excluded.budget_minutes, allow_overage=excluded.allow_overage,
          current_version_id=excluded.current_version_id`, appId, name, owner, Number(enabled), Number(isDefault), now, free,
        warning, budget, Number(overage), versionId, mode);
      if (newVersion) {
        const old = prior && this.version(prior.current_version_id);
        const sourceKey = appKey ?? (old?.encrypted_key ? this.store.decrypt(old.encrypted_key, 'key:' + old.id) : null);
        const sourceManagement = management === undefined
          ? (old?.management_credentials
            ? this.store.decrypt(old.management_credentials, 'management:' + old.id) : null)
          : management && JSON.stringify(management);
        this.store.run('INSERT INTO rtc_app_versions VALUES (?,?,?,?,?,?)', versionId, appId, providerAppId,
          sourceKey ? this.store.encrypt(sourceKey, 'key:' + versionId) : null,
          sourceManagement ? this.store.encrypt(sourceManagement, 'management:' + versionId) : null, now);
      }
      if (hostIds !== undefined) {
        this.store.run('DELETE FROM app_hosts WHERE app_id = ?', appId);
        for (const hostId of hostIds) {
          if (!this.store.get("SELECT id FROM accounts WHERE id = ? AND role = 'host'", hostId)) {
            throw new ApiError(400, 'HOST_NOT_FOUND', '授权的主持人不存在。');
          }
          this.store.run('INSERT INTO app_hosts VALUES (?,?)', appId, hostId);
        }
      }
      this.store.audit(account.username, prior ? 'rtc_app.update' : 'rtc_app.create', appId);
      const saved = this.app(appId);
      if (!saved) throw new Error('RTC app not found after save');
      return this.dto(saved, true);
    });
  }

  hosts() {
    return this.store.all<StaffRow>("SELECT * FROM accounts WHERE role = 'host' ORDER BY username").map(hostDTO);
  }

  async createHost(actor: Account, body: unknown) {
    const input = object(body);
    const name = username(input.username);
    const password = word(input.password, '密码', 12, 128, false);
    const pass = await hashPassword(password);
    const id = randomId();
    return this.store.transaction(() => {
      if (this.store.get('SELECT id FROM accounts WHERE username = ?', name)) throw new ApiError(409, 'USERNAME_IN_USE', '此账号已存在。');
      this.store.run("INSERT INTO accounts VALUES (?,?,?,'host',1)", id, name, pass);
      this.store.audit(actor.username, 'host.create', id);
      return { id, username: name, role: 'host' as const, enabled: true };
    });
  }

  async updateHost(actor: Account, id: string, body: unknown) {
    const input = object(body);
    const hash = input.password === undefined ? undefined : await hashPassword(word(input.password, '密码', 12, 128, false));
    const enabled = input.enabled === undefined ? undefined : checkbox(input.enabled, '启用');
    return this.store.transaction(() => {
      const host = this.store.get<StaffRow>("SELECT * FROM accounts WHERE id = ? AND role = 'host'", id);
      if (!host) throw new ApiError(404, 'HOST_NOT_FOUND', '主持人不存在。');
      const next = { ...host, enabled: enabled === undefined ? host.enabled : Number(enabled), pass_hash: hash ?? host.pass_hash };
      this.store.run('UPDATE accounts SET enabled = ?, pass_hash = ? WHERE id = ?', next.enabled, next.pass_hash, id);
      if (hash || !next.enabled) this.store.run('DELETE FROM sessions WHERE account_id = ?', id);
      this.store.audit(actor.username, 'host.update', id);
      return hostDTO(next);
    });
  }

  settings() {
    return { maxDurationMinutes: this.store.get<{ value: number }>("SELECT value FROM settings WHERE key = 'maxDurationMinutes'")?.value ?? 180 };
  }

  saveSettings(actor: Account, body: unknown) {
    const maxDurationMinutes = integer(object(body).maxDurationMinutes, '最长会议时长', 1, 360);
    this.store.transaction(() => {
      this.store.run("UPDATE settings SET value = ? WHERE key = 'maxDurationMinutes'", maxDurationMinutes);
      this.store.audit(actor.username, 'settings.update', 'maxDurationMinutes');
    });
    return { maxDurationMinutes };
  }

  audit() {
    return this.store.all<AuditEvent>('SELECT id, actor, action, target, at FROM audit ORDER BY id DESC LIMIT 200');
  }
}
