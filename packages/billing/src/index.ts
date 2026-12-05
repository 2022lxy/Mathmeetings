import type { DatabaseSync } from 'node:sqlite';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const BEIJING_OFFSET = 8 * 60 * MINUTE;

export interface BillingPolicy {
  freeMinutes: number;
  warningMinutes: number;
  budgetMinutes: number;
  allowOverage: boolean;
}

interface Window {
  startsAt: number;
  endsAt: number;
}

interface Reservation extends Window {
  meetingId: string;
  appId: string;
  maxParticipants: number;
}

interface TokenGrant {
  meetingId: string;
  memberId: string;
  issuedAt: number;
  expiresAt: number;
}

interface Month extends Window {
  label: string;
}

interface Exposure extends Window {
  meetingId: string;
  memberId: string;
}

type ProviderUsage = { minutes: number; through: number };

export class BillingError extends Error {
  readonly statusCode = 409;
}

function billingMonth(at: number): Month {
  const beijing = new Date(at + BEIJING_OFFSET);
  const year = beijing.getUTCFullYear();
  const month = beijing.getUTCMonth();
  return {
    label: `${year}-${String(month + 1).padStart(2, '0')}`,
    startsAt: Date.UTC(year, month, 1) - BEIJING_OFFSET,
    endsAt: Date.UTC(year, month + 1, 1) - BEIJING_OFFSET,
  };
}

function* billingMonths(window: Window): Generator<Month> {
  for (let at = window.startsAt; at < window.endsAt;) {
    const month = billingMonth(at);
    yield month;
    at = month.endsAt;
  }
}

// Round each exposure upward per Beijing calendar day. Keeping short gaps
// separate deliberately overestimates usage when the provider aggregates them.
function roundedMinutes(window: Window, month: Month, until = Infinity): number {
  const end = Math.min(window.endsAt, month.endsAt, until);
  let minutes = 0;
  for (let at = Math.max(window.startsAt, month.startsAt); at < end;) {
    const nextMidnight = (Math.floor((at + BEIJING_OFFSET) / DAY) + 1) * DAY - BEIJING_OFFSET;
    const sliceEnd = Math.min(end, nextMidnight);
    minutes += Math.ceil((sliceEnd - at) / MINUTE);
    at = sliceEnd;
  }
  return minutes;
}

function provisionedMinutes(reservation: Reservation, month: Month): number {
  const base = roundedMinutes(reservation, month);
  return base === 0 ? 0 : (base + 1) * reservation.maxParticipants;
}

function limit(policy: BillingPolicy): number {
  return policy.allowOverage ? policy.budgetMinutes : Math.min(policy.freeMinutes, policy.budgetMinutes);
}

export class BillingGuard {
  constructor(
    private readonly db: DatabaseSync,
    private readonly getPolicy: (appId: string) => BillingPolicy,
    private readonly getProviderUsage: (appId: string, month: string) => ProviderUsage | null = () => null,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS billing_reservations (
        meetingId TEXT PRIMARY KEY,
        appId TEXT NOT NULL,
        startsAt INTEGER NOT NULL,
        endsAt INTEGER NOT NULL,
        maxParticipants INTEGER NOT NULL,
        closedAt INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS billing_instant_meetings (
        meetingId TEXT PRIMARY KEY REFERENCES billing_reservations(meetingId)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS billing_reservations_app ON billing_reservations (appId, startsAt, endsAt);
      CREATE TABLE IF NOT EXISTS billing_exposures (
        meetingId TEXT NOT NULL REFERENCES billing_reservations(meetingId),
        memberId TEXT NOT NULL,
        startsAt INTEGER NOT NULL,
        endsAt INTEGER NOT NULL,
        PRIMARY KEY (meetingId, memberId, startsAt)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS billing_exposures_expiry ON billing_exposures (meetingId, endsAt);
    `);
  }

  // The caller groups each operation with its meeting mutation in BEGIN IMMEDIATE.
  reserve(reservation: Reservation, now: number, instant = false): void {
    const { appId, startsAt, endsAt, meetingId, maxParticipants } = reservation;
    if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt) ||
        !Number.isSafeInteger(maxParticipants) || maxParticipants < 1 || endsAt <= startsAt || endsAt <= now) {
      throw new BillingError('会议预算的时段或人数不有效');
    }
    if (!instant) this.checkReservationBudget(reservation, now);
    this.db.prepare(`
      INSERT INTO billing_reservations (meetingId, appId, startsAt, endsAt, maxParticipants)
      VALUES (?, ?, ?, ?, ?)
    `).run(meetingId, appId, startsAt, endsAt, maxParticipants);
    if (instant) this.db.prepare('INSERT INTO billing_instant_meetings VALUES (?)').run(meetingId);
  }

  isInstant(meetingId: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM billing_instant_meetings WHERE meetingId = ?').get(meetingId));
  }

  private checkReservationBudget(reservation: Reservation, now: number) {
    const { appId } = reservation;
    const policy = this.getPolicy(appId);
    for (const month of billingMonths(reservation)) {
      const committed = this.totals(appId, month, now).committedMinutes;
      if (committed + provisionedMinutes(reservation, month) > limit(policy)) {
        throw new BillingError(`${month.label} 本地月度预算不足：本场需预留 ${provisionedMinutes(reservation, month)} 人分钟，剩余 ${Math.max(0, limit(policy) - committed)} 人分钟。请在管理后台核对 SQLite 用量、未到期授权和会议预留。官方剩余额度未核实`);
      }
    }
  }

  assertAuthorized(input: { meetingId: string; memberId: string; now: number; expiresAt: number }): void {
    const { meetingId, memberId, now, expiresAt } = input;
    const reservation = this.db.prepare('SELECT * FROM billing_reservations WHERE meetingId = ?')
      .get(meetingId) as (Reservation & { closedAt: number | null }) | undefined;
    if (!reservation || reservation.closedAt !== null || now < reservation.startsAt ||
        expiresAt <= now || expiresAt > reservation.endsAt) {
      throw new BillingError('会议没有覆盖此授权时间的有效预算');
    }
    const outstanding = this.db.prepare(`
      SELECT COUNT(DISTINCT memberId) AS count FROM billing_exposures
      WHERE meetingId = ? AND endsAt > ? AND memberId <> ?
    `).get(meetingId, now, memberId);
    if (Number(outstanding?.count) >= reservation.maxParticipants) {
      throw new BillingError('成员授权名额尚未释放，请在旧 Token 到期后重试');
    }

    if (this.isInstant(meetingId)) return;
    const window = { startsAt: now, endsAt: expiresAt };
    const merged = this.mergeWindow(meetingId, memberId, window);
    const policy = this.getPolicy(reservation.appId);
    for (const month of billingMonths(window)) {
      const projection = this.totals(reservation.appId, month, now, {
        meetingId, memberId, ...merged.window,
      });
      if (projection.committedMinutes > limit(policy)) {
        throw new BillingError(`${month.label} 月度预算不足，已暂停签发和续期`);
      }
    }
  }

  recordGrant({ meetingId, memberId, issuedAt, expiresAt }: TokenGrant): void {
    const { window, overlap } = this.mergeWindow(meetingId, memberId, { startsAt: issuedAt, endsAt: expiresAt });
    const remove = this.db.prepare('DELETE FROM billing_exposures WHERE meetingId = ? AND memberId = ? AND startsAt = ?');
    for (const previous of overlap) {
      remove.run(meetingId, memberId, previous.startsAt);
    }
    this.db.prepare('INSERT INTO billing_exposures VALUES (?, ?, ?, ?)')
      .run(meetingId, memberId, window.startsAt, window.endsAt);
  }

  release(meetingId: string, now: number): void {
    this.db.prepare('UPDATE billing_reservations SET closedAt = ? WHERE meetingId = ? AND closedAt IS NULL')
      .run(now, meetingId);
  }

  summary(appId: string, now: number, repairable = new Set<string>()) {
    const month = billingMonth(now);
    const policy = this.getPolicy(appId);
    const totals = this.totals(appId, month, now, undefined, repairable);
    return {
      month: month.label,
      ...totals,
      ...policy,
      limitMinutes: limit(policy),
      availableMinutes: Math.max(0, limit(policy) - totals.committedMinutes),
      warning: totals.committedMinutes >= policy.warningMinutes,
      settledMinutes: null,
    };
  }

  private mergeWindow(meetingId: string, memberId: string, incoming: Window) {
    const overlap = this.db.prepare(`
      SELECT startsAt, endsAt FROM billing_exposures
      WHERE meetingId = ? AND memberId = ? AND startsAt <= ? AND endsAt >= ?
    `).all(meetingId, memberId, incoming.endsAt, incoming.startsAt) as unknown as Window[];
    const window = { ...incoming };
    for (const existing of overlap) {
      window.startsAt = Math.min(window.startsAt, existing.startsAt);
      window.endsAt = Math.max(window.endsAt, existing.endsAt);
    }
    return { window, overlap };
  }

  private totals(appId: string, month: Month, now: number, proposed?: Exposure, repairable?: Set<string>) {
    const reservations = this.db.prepare(`
      SELECT r.*, i.meetingId AS instant FROM billing_reservations r LEFT JOIN billing_instant_meetings i USING (meetingId) WHERE appId = ? AND startsAt < ? AND endsAt > ?
    `).all(appId, month.endsAt, month.startsAt) as unknown as Array<Reservation & { closedAt: number | null; instant: string | null }>;
    const exposures = this.db.prepare(`
      SELECT e.* FROM billing_exposures e JOIN billing_reservations r ON e.meetingId = r.meetingId
      WHERE r.appId = ? AND e.startsAt < ? AND e.endsAt > ?
    `).all(appId, month.endsAt, month.startsAt) as unknown as Exposure[];
    const byMeeting = new Map<string, { estimated: number; throughExpiry: number }>();
    const reported = this.getProviderUsage(appId, month.label);
    let estimateThroughReport = 0;
    if (proposed) {
      exposures.push(proposed);
    }
    for (const exposure of exposures) {
      if (proposed && exposure !== proposed && exposure.meetingId === proposed.meetingId &&
          exposure.memberId === proposed.memberId && exposure.startsAt <= proposed.endsAt &&
          exposure.endsAt >= proposed.startsAt) {
        continue;
      }
      const totals = byMeeting.get(exposure.meetingId) ?? { estimated: 0, throughExpiry: 0 };
      totals.estimated += roundedMinutes(exposure, month, now);
      totals.throughExpiry += roundedMinutes(exposure, month);
      if (reported) estimateThroughReport += roundedMinutes(exposure, month, reported.through);
      byMeeting.set(exposure.meetingId, totals);
    }
    let estimatedMinutes = 0;
    let outstandingGrantMinutes = 0;
    let reservedMinutes = 0;
    let repairableMinutes = 0;
    for (const reservation of reservations) {
      const totals = byMeeting.get(reservation.meetingId) ?? { estimated: 0, throughExpiry: 0 };
      estimatedMinutes += totals.estimated;
      outstandingGrantMinutes += totals.throughExpiry - totals.estimated;
      if (!reservation.instant && reservation.closedAt === null && reservation.endsAt > now) {
        const remaining = Math.max(0, provisionedMinutes(reservation, month) - totals.throughExpiry);
        reservedMinutes += remaining;
        if (repairable?.has(reservation.meetingId)) repairableMinutes += remaining;
      }
    }
    const providerExcess = reported ? Math.max(0, reported.minutes - estimateThroughReport) : 0;
    return {
      estimatedMinutes,
      reservedMinutes,
      outstandingGrantMinutes,
      repairableMinutes,
      committedMinutes: estimatedMinutes + outstandingGrantMinutes + reservedMinutes + providerExcess,
      providerConfirmedMinutes: reported?.minutes ?? null,
      providerThrough: reported?.through ?? null,
    };
  }
}
