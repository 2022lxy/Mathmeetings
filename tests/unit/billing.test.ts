import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BillingGuard, type BillingPolicy } from '../../packages/billing/src/index.ts';

const minute = 60_000;
const start = Date.parse('2026-06-17T12:00:00+08:00');
let path: string;
let db: DatabaseSync;
let guard: BillingGuard;
let policy: BillingPolicy;

function room(meetingId: string, startsAt = start, through = 10, maxParticipants = 2, appId = 'app-a') {
  return { meetingId, appId, startsAt, endsAt: startsAt + through * minute, maxParticipants };
}

function grant(meetingId: string, memberId: string, issuedAt: number, expiresAt: number) {
  guard.assertAuthorized({ meetingId, memberId, now: issuedAt, expiresAt });
  guard.recordGrant({ meetingId, memberId, issuedAt, expiresAt });
}

beforeEach(() => {
  path = mkdtempSync(join(tmpdir(), 'mathmeeting-billing-'));
  db = new DatabaseSync(join(path, 'app.sqlite'));
  policy = { freeMinutes: 10_000, warningMinutes: 26, budgetMinutes: 35, allowOverage: false };
  guard = new BillingGuard(db, () => policy);
});

afterEach(() => {
  db.close();
  rmSync(path, { recursive: true, force: true });
});

describe('会议预算', () => {
  it('counts open reservations once and isolates different apps', () => {
    guard.reserve(room('first'), start);
    expect(() => guard.reserve(room('second'), start)).toThrow('月度预算不足');
    guard.reserve(room('other', start, 10, 2, 'app-b'), start);
    expect(guard.summary('app-a', start)).toMatchObject({ reservedMinutes: 22, committedMinutes: 22 });
    expect(guard.summary('app-b', start).reservedMinutes).toBe(22);
  });

  it('merges overlapping renewals and retains issued exposure after close and restart', () => {
    guard.reserve(room('first'), start);
    grant('first', 'one', start, start + 5 * minute);
    grant('first', 'one', start + 3 * minute, start + 8 * minute);
    guard.release('first', start + 4 * minute);
    db.close();
    db = new DatabaseSync(join(path, 'app.sqlite'));
    guard = new BillingGuard(db, () => policy);
    expect(guard.summary('app-a', start + 4 * minute)).toMatchObject({
      estimatedMinutes: 4, reservedMinutes: 0, outstandingGrantMinutes: 4, committedMinutes: 8,
    });
    expect(() => grant('first', 'one', start + 4 * minute, start + 8 * minute)).toThrow('有效预算');
    expect(guard.summary('app-a', start + 10 * minute).estimatedMinutes).toBe(8);
  });

  it('cuts Beijing month boundaries and checks both budgets', () => {
    const last = Date.parse('2026-06-30T23:58:00+08:00');
    guard.reserve(room('crossing', last, 5), last);
    grant('crossing', 'one', last, last + 5 * minute);
    const june = guard.summary('app-a', last + minute);
    const july = guard.summary('app-a', last + 3 * minute);
    expect(june).toMatchObject({ month: '2026-06', committedMinutes: 6, estimatedMinutes: 1 });
    expect(july).toMatchObject({ month: '2026-07', committedMinutes: 8, estimatedMinutes: 1 });
    policy.budgetMinutes = 7;
    expect(() => grant('crossing', 'two', last + minute, last + 4 * minute)).toThrow('2026-07');
  });

  it('rejects replacement until an issued member lease expires', () => {
    guard.reserve(room('first', start, 10, 1), start);
    grant('first', 'one', start, start + 3 * minute);
    expect(() => grant('first', 'two', start + 2 * minute, start + 6 * minute)).toThrow('授权名额');
    grant('first', 'two', start + 3 * minute, start + 6 * minute);
    expect(guard.summary('app-a', start + 3 * minute).committedMinutes).toBe(11);
  });

  it('enforces hard deadlines and caps overage by policy', () => {
    policy.freeMinutes = 20;
    expect(() => guard.reserve(room('first'), start)).toThrow('月度预算不足');
    policy.allowOverage = true;
    guard.reserve(room('first'), start);
    expect(() => grant('first', 'one', start, start + 11 * minute)).toThrow('有效预算');
    expect(guard.summary('app-a', start).warning).toBe(false);
  });

  it('rolls back exposure and reservations alongside failed meeting writes', () => {
    db.exec('BEGIN IMMEDIATE');
    guard.reserve(room('test'), start);
    grant('test', 'one', start, start + 5 * minute);
    db.exec('ROLLBACK');
    expect(guard.summary('app-a', start + minute).committedMinutes).toBe(0);
    guard.reserve(room('retry'), start + minute);
  });
});

it('uses provider observations for covered days and counts later local exposure once', () => {
  const through = Date.parse('2026-06-18T00:00:00+08:00');
  guard = new BillingGuard(db, () => policy, () => ({ minutes: 12, through }));
  guard.reserve(room('used'), start);
  grant('used', 'one', start, start + 5 * minute);
  guard.release('used', start + 5 * minute);
  guard.reserve(room('live', through), through);
  expect(guard.summary('app-a', through)).toMatchObject({
    estimatedMinutes: 5, reservedMinutes: 22, committedMinutes: 34,
    providerConfirmedMinutes: 12, providerThrough: through,
  });
});
