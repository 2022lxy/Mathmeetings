import { createHash, createHmac } from 'node:crypto';

export type ManagementCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
};

export type ProviderUsageDay = {
  startsAt: number;
  audio: number;
  video360p: number;
  video720p: number;
  video1080p: number;
  video2k: number;
  video4k: number;
  totalMinutes: number;
};

type UsageWindow = { startTime: number; endTime: number };
type Operation = 'BanRoomUser' | 'ListUsages';
type RequestOptions = { fetch?: typeof fetch; now?: () => Date };

const host = 'rtc.volcengineapi.com';
const region = 'cn-north-1';
const service = 'rtc';
const dayMilliseconds = 86_400_000;
const beijingOffset = 28_800_000;
const publicationDelay = 28_800_000;
const versions: Record<Operation, string> = {
  BanRoomUser: '2023-11-01',
  ListUsages: '2024-03-01',
};

function sha256(data: string) {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: string | Buffer, data: string) {
  return createHmac('sha256', key).update(data).digest();
}

export function startOfBeijingDay(time: number) {
  return Math.floor((time + beijingOffset) / dayMilliseconds) * dayMilliseconds - beijingOffset;
}

export function reconcilableUsageWindow(now: number): UsageWindow {
  const oldest = now - 30 * dayMilliseconds;
  return {
    startTime: startOfBeijingDay(oldest) + dayMilliseconds,
    endTime: startOfBeijingDay(now - publicationDelay),
  };
}

export function signManagementRequest(
  credentials: ManagementCredentials, action: Operation, payload: Record<string, unknown>, date: Date,
) {
  const query = new URLSearchParams({ Action: action, Version: versions[action] }).toString();
  const timestamp = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = timestamp.slice(0, 8);
  const body = JSON.stringify(payload);
  const bodyHash = sha256(body);
  const headers: Record<string, string> = { host, 'x-content-sha256': bodyHash, 'x-date': timestamp };
  if (credentials.sessionToken) headers['x-security-token'] = credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signed = names.join(';');
  const request = ['POST', '/', query, canonicalHeaders, signed, bodyHash].join('\n');
  const scope = [day, region, service, 'request'].join('/');
  const regionalKey = hmac(hmac(credentials.secretAccessKey, day), region);
  const signingKey = hmac(hmac(regionalKey, service), 'request');
  const signature = hmac(signingKey, ['HMAC-SHA256', timestamp, scope, sha256(request)].join('\n')).toString('hex');
  headers['content-type'] = 'application/json';
  headers.authorization = `HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  return { url: `https://${host}/?${query}`, headers, body };
}

export class RtcManagementError extends Error {
  constructor(readonly kind: 'transport' | 'upstream' | 'invalid_response' | 'access_denied' | 'payment_required', readonly requestId: string | null = null) {
    super({
      transport: 'RTC 管理接口暂不可用。',
      access_denied: '火山引擎拒绝了管理 API 鉴权，请核对 IAM 权限和凭证。',
      payment_required: '火山引擎要求处理付款，请在费用中心核对欠费及服务状态。',
      upstream: 'RTC 管理接口未确认操作。',
      invalid_response: 'RTC 管理接口返回内容无效。',
    }[kind]);
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

function usageValue(row: Record<string, unknown>, field: string) {
  const value = row[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RtcManagementError('invalid_response');
  }
  return value;
}

function utcSeconds(time: number) {
  return new Date(time).toISOString().replace(/\.000Z$/, 'Z');
}

export class VolcRtcManagement {
  readonly #credentials: ManagementCredentials;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;

  constructor(credentials: ManagementCredentials, options: RequestOptions = {}) {
    this.#credentials = { ...credentials };
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
  }

  private async call(action: Operation, payload: Record<string, unknown>) {
    const { url, headers, body } = signManagementRequest(this.#credentials, action, payload, this.#now());
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(6000),
      });
    } catch {
      throw new RtcManagementError('transport');
    }
    const data = object(await response.json().catch(() => undefined));
    const metadata = object(data?.ResponseMetadata);
    const reportedId = metadata?.RequestId;
    const requestId = typeof reportedId === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(reportedId) ? reportedId : null;
    if (metadata && response.status === 402) throw new RtcManagementError('payment_required', requestId);
    if (metadata && [401, 403].includes(response.status)) throw new RtcManagementError('access_denied', requestId);
    if (!response.ok || metadata?.Error) throw new RtcManagementError('upstream', requestId);

    const result = object(data?.Result);
    if (!metadata || !result) throw new RtcManagementError('invalid_response', requestId);
    return { result, requestId };
  }

  async banRoom(input: { appId: string; roomId: string; userId?: string; forbiddenIntervalSeconds: number }) {
    const { appId, roomId, userId, forbiddenIntervalSeconds } = input;
    if (!appId.trim() || !roomId.trim() || (userId !== undefined && !userId.trim()) ||
      !Number.isInteger(forbiddenIntervalSeconds) || forbiddenIntervalSeconds < 10 || forbiddenIntervalSeconds > 604800) {
      throw new RangeError('封禁操作要求指定房间与 10 至 604800 秒的重新入会限制。');
    }
    const { result, requestId } = await this.call('BanRoomUser', {
      AppId: appId, RoomId: roomId, UserId: userId, ForbiddenInterval: forbiddenIntervalSeconds,
    });
    if (result.Message !== 'success') throw new RtcManagementError('upstream', requestId);
    return { requestId };
  }

  async listUsages(input: { appId: string } & UsageWindow) {
    const { appId, startTime, endTime } = input;
    if (!appId.trim() || startTime !== startOfBeijingDay(startTime) || endTime !== startOfBeijingDay(endTime) ||
      endTime <= startTime || endTime - startTime > 30 * dayMilliseconds) {
      throw new RangeError('用量查询要求指定不超过 30 天的完整北京时间日期区间。');
    }
    const { result, requestId } = await this.call('ListUsages', {
      AppId: appId, StartTime: utcSeconds(startTime), EndTime: utcSeconds(endTime),
    });
    if (!Array.isArray(result.Usages)) throw new RtcManagementError('invalid_response', requestId);
    const days: ProviderUsageDay[] = [];
    const timestamps = new Set<number>();
    for (const value of result.Usages) {
      const row = object(value);
      if (!row || typeof row.TimeStamp !== 'string') throw new RtcManagementError('invalid_response', requestId);
      const startsAt = Date.parse(row.TimeStamp);
      if (startsAt !== startOfBeijingDay(startsAt)) throw new RtcManagementError('invalid_response', requestId);
      if (startsAt === endTime) continue;
      if (startsAt < startTime || startsAt > endTime || timestamps.has(startsAt)) {
        throw new RtcManagementError('invalid_response', requestId);
      }
      const audio = usageValue(row, 'Audio');
      const video360p = usageValue(row, 'VideoSDM');
      const video720p = usageValue(row, 'VideoSD');
      const video1080p = usageValue(row, 'VideoHD');
      const video2k = usageValue(row, 'Video2K');
      const video4k = usageValue(row, 'Video4K');
      const totalMinutes = audio + video360p + video720p + video1080p + video2k + video4k;
      if (!Number.isSafeInteger(totalMinutes)) throw new RtcManagementError('invalid_response', requestId);
      timestamps.add(startsAt);
      days.push({ startsAt, audio, video360p, video720p, video1080p, video2k, video4k, totalMinutes });
    }
    return { requestId, days: days.sort((first, second) => first.startsAt - second.startsAt) };
  }
}
