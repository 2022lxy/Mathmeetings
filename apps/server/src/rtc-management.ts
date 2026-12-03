import { reconcilableUsageWindow, RtcManagementError, VolcRtcManagement, type ManagementCredentials, type ProviderUsageDay } from '../../../packages/rtc-provider/management.ts';
import { ApiError, type Store } from './store.ts';

type Version = { id: string; provider_app_id: string; management_credentials: string };
type StopJob = { id: number; version_id: string; room_id: string; member_id: string; attempts: number };
type UsageRow = { day_start: number; minutes: number };
type ManagementClient = Pick<VolcRtcManagement, 'banRoom' | 'listUsages'>;

const hour = 60 * 60_000;
const day = 24 * hour;
const beijingOffset = 8 * hour;

export class RtcManagement {
  #pending: Promise<void> | undefined;
  #closing = false;
  #lastUsageRequest = 0;

  constructor(
    private readonly store: Store,
    private readonly createClient: (credentials: ManagementCredentials) => ManagementClient = (credentials) => new VolcRtcManagement(credentials),
    private readonly clock: () => number = Date.now,
  ) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS rtc_stop_jobs (
        id INTEGER PRIMARY KEY,
        version_id TEXT NOT NULL REFERENCES rtc_app_versions(id),
        room_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL,
        completed_at INTEGER,
        UNIQUE(version_id, room_id, member_id)
      );
      CREATE INDEX IF NOT EXISTS rtc_stops_pending ON rtc_stop_jobs(next_attempt_at) WHERE completed_at IS NULL;
      CREATE TABLE IF NOT EXISTS rtc_provider_days (
        provider_app_id TEXT NOT NULL,
        day_start INTEGER NOT NULL,
        minutes INTEGER NOT NULL,
        PRIMARY KEY (provider_app_id, day_start)
      );
      CREATE TABLE IF NOT EXISTS rtc_usage_success (provider_app_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rtc_provider_sync (
        provider_app_id TEXT PRIMARY KEY,
        next_attempt_at INTEGER NOT NULL
      );
    `);
  }

  queueStop(versionId: string, meetingId: string, memberId?: string) {
    if (!this.stopVersions(versionId).length) return false;
    this.store.run(`
      INSERT OR IGNORE INTO rtc_stop_jobs(version_id,room_id,member_id,next_attempt_at) VALUES (?,?,?,?)
    `, versionId, meetingId, memberId ?? '', this.clock());
    return true;
  }

  confirmedUsage(appId: string, month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
    const start = Date.parse(month + '-01T00:00:00+08:00');
    const shifted = new Date(start + beijingOffset);
    const end = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) - beijingOffset;
    const rows = this.store.all<UsageRow>(`
      SELECT d.day_start,d.minutes
      FROM rtc_apps a JOIN rtc_app_versions v ON v.id=a.current_version_id
      JOIN rtc_provider_days d ON d.provider_app_id=v.provider_app_id
      WHERE a.id=? AND a.mode='volcengine' AND d.day_start>=? AND d.day_start<?
      ORDER BY d.day_start
    `, appId, start, end);
    let through = start;
    let minutes = 0;
    for (const row of rows) {
      if (row.day_start !== through) break;
      minutes += row.minutes;
      through += day;
    }
    return through === start || !Number.isSafeInteger(minutes) ? null : { minutes, through };
  }

  run(): Promise<void> {
    if (this.#closing) return Promise.resolve();
    this.#pending ??= this.process().finally(() => { this.#pending = undefined; });
    return this.#pending;
  }

  async testUsageAccess(appId: string, actor: string) {
    const version = this.store.get<Version>(`
      SELECT v.id,v.provider_app_id,v.management_credentials FROM rtc_apps a
      JOIN rtc_app_versions v ON v.id=a.current_version_id
      WHERE a.id=? AND a.mode='volcengine' AND v.management_credentials IS NOT NULL
    `, appId);
    if (!version) throw new ApiError(409, 'RTC_IAM_MISSING', '未配置此应用的 IAM 用量查询凭证。');
    this.store.audit(actor, 'rtc.test_usage_access', appId);
    try {
      await this.client(version).listUsages({appId:version.provider_app_id, ...reconcilableUsageWindow(this.clock())});
    } catch (error) {
      if (error instanceof RtcManagementError && ['access_denied', 'payment_required'].includes(error.kind))
        throw new ApiError(502, error.kind === 'access_denied' ? 'RTC_IAM_DENIED' : 'RTC_PAYMENT_REQUIRED', error.message);
      throw new ApiError(502, 'RTC_USAGE_UNVERIFIED', '用量接口未确认请求。请核对 IAM 权限、AppID 和网络。这次检测没有签发媒体 Token。');
    }
    return {ok:true};
  }

  async close() {
    this.#closing = true;
    await this.#pending;
  }

  private client(version: Version) {
    const raw: unknown = JSON.parse(this.store.decrypt(version.management_credentials, 'management:' + version.id));
    if (!raw || typeof raw !== 'object' ||
      !('accessKeyId' in raw) || typeof raw.accessKeyId !== 'string' || !raw.accessKeyId ||
      !('secretAccessKey' in raw) || typeof raw.secretAccessKey !== 'string' || !raw.secretAccessKey ||
      ('sessionToken' in raw && raw.sessionToken !== undefined && typeof raw.sessionToken !== 'string')) {
      throw new Error('RTC 管理授权配置无效。');
    }
    return this.createClient({
      accessKeyId: raw.accessKeyId,
      secretAccessKey: raw.secretAccessKey,
      sessionToken: 'sessionToken' in raw && typeof raw.sessionToken === 'string' ? raw.sessionToken : undefined,
    });
  }

  private async process() {
    const due = this.store.all<StopJob>(`
      SELECT id,version_id,room_id,member_id,attempts FROM rtc_stop_jobs
      WHERE completed_at IS NULL AND next_attempt_at<=? ORDER BY next_attempt_at,id LIMIT 4
    `, this.clock());
    for (const job of due) {
      if (this.#closing) return;
      await this.stop(job);
    }
    if (due.length < 4 && !this.#closing) await this.reconcileOne();
  }

  private async stop(job: StopJob) {
    try {
      await this.sendStop(job);
    } catch {
      const retry = Math.min(5 * 60_000, 5000 * (2 ** Math.min(job.attempts, 6)));
      this.store.transaction(() => {
        this.store.run('UPDATE rtc_stop_jobs SET attempts=attempts+1,next_attempt_at=? WHERE id=? AND completed_at IS NULL',
          this.clock() + retry, job.id);
        if (!job.attempts) this.store.audit('system', 'rtc_stop_retry', job.member_id || job.room_id);
      });
      return;
    }
    this.store.transaction(() => {
      this.store.run('UPDATE rtc_stop_jobs SET completed_at=? WHERE id=?', this.clock(), job.id);
      this.store.audit('system', 'rtc_stop_confirmed', job.member_id || job.room_id);
    });
  }

  private stopVersions(versionId: string) {
    return this.store.all<Version>(`
      SELECT candidate.id,candidate.provider_app_id,candidate.management_credentials
      FROM rtc_app_versions bound JOIN rtc_apps a ON a.id=bound.rtc_app_id
      JOIN rtc_app_versions candidate ON candidate.id IN (bound.id,a.current_version_id)
      WHERE bound.id=? AND a.mode='volcengine' AND candidate.provider_app_id=bound.provider_app_id
        AND candidate.encrypted_key IS NOT NULL AND candidate.management_credentials IS NOT NULL
      ORDER BY candidate.id=a.current_version_id DESC
    `, versionId);
  }

  private async sendStop(job: StopJob) {
    const [current, prior] = this.stopVersions(job.version_id);
    if (!current) throw new Error('RTC 管理授权配置不可用。');
    const stop = {
      appId: current.provider_app_id,
      roomId: job.room_id,
      userId: job.member_id || undefined,
      forbiddenIntervalSeconds: 600,
    };
    try {
      await this.client(current).banRoom(stop);
    } catch (error) {
      if (!prior || !(error instanceof RtcManagementError) || error.kind !== 'upstream') throw error;
      await this.client(prior).banRoom(stop);
    }
  }

  private async reconcileOne() {
    const now = this.clock();
    if (now - this.#lastUsageRequest < 1000) return;
    const window = reconcilableUsageWindow(now);
    const version = this.store.get<Version>(`
      SELECT v.id,v.provider_app_id,v.management_credentials
      FROM rtc_apps a JOIN rtc_app_versions v ON v.id=a.current_version_id
      LEFT JOIN rtc_provider_sync s ON s.provider_app_id=v.provider_app_id
      WHERE a.mode='volcengine' AND a.enabled=1 AND v.management_credentials IS NOT NULL
        AND (s.next_attempt_at IS NULL OR s.next_attempt_at<=?)
      ORDER BY COALESCE(s.next_attempt_at,0),v.id LIMIT 1
    `, now);
    if (!version) return;
    this.#lastUsageRequest = now;
    let days: ProviderUsageDay[];
    try {
      ({ days } = await this.client(version).listUsages({ appId: version.provider_app_id, ...window }));
    } catch {
      this.scheduleSync(version.provider_app_id, now + hour);
      this.store.audit('system', 'rtc_usage_unavailable', version.id);
      return;
    }
    this.store.transaction(() => {
      for (const row of days) {
        this.store.run(`
          INSERT INTO rtc_provider_days(provider_app_id,day_start,minutes) VALUES (?,?,?)
          ON CONFLICT(provider_app_id,day_start) DO UPDATE SET minutes=excluded.minutes
        `, version.provider_app_id, row.startsAt, row.totalMinutes);
      }
      this.store.run('INSERT INTO rtc_usage_success VALUES (?,?) ON CONFLICT(provider_app_id) DO UPDATE SET at=excluded.at', version.provider_app_id, now);
      this.scheduleSync(version.provider_app_id, now + 6 * hour);
    });
  }

  private scheduleSync(providerAppId: string, next: number) {
    this.store.run(`
      INSERT INTO rtc_provider_sync(provider_app_id,next_attempt_at) VALUES (?,?)
      ON CONFLICT(provider_app_id) DO UPDATE SET next_attempt_at=excluded.next_attempt_at
    `, providerAppId, next);
  }
}
