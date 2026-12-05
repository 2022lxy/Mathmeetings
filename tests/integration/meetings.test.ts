import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildApp, readConfig } from '../../apps/server/src/index.ts';
import type { Meeting, RtcGrant, Snapshot } from '../../packages/shared/src/index.ts';

const origin = 'http://localhost:3000';
const credentials = { username: 'integration-admin', password: 'integration-mock-password' };
let app: FastifyInstance;
let directory: string;
let config: ReturnType<typeof readConfig>;
let host: string;

function post(url: string, payload: object = {}, cookie?: string) {
  return app.inject({ method: 'POST', url, payload, headers: { origin, ...(cookie && { cookie }) } });
}

function get(url: string, cookie?: string) {
  return app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
}

function cookieFrom(response: Awaited<ReturnType<typeof post>>) {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) throw new Error('Expected session cookie');
  return value.split(';')[0];
}

async function createRoom(options: Partial<Meeting> & { password?: string } = {}) {
  const response = await post('/api/meetings', {
    name: '公式与文档讨论班', durationMinutes: 150, maxParticipants: 15,
    waitingRoom: false, allowShareRequests: true, ...options,
  }, host);
  expect(response.statusCode, response.body).toBeLessThan(300);
  return '/api/meetings/' + response.json<{ meeting: Meeting }>().meeting.id;
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'mathmeeting-api-'));
  config = readConfig({
    APP_ORIGIN: origin, DATABASE_PATH: join(directory, 'test.sqlite'), RTC_MODE: 'mock',
    MASTER_KEY: randomBytes(32).toString('hex'), ADMIN_USERNAME: credentials.username,
    ADMIN_PASSWORD: credentials.password,
  });
  app = await buildApp(config);
  const response = await post('/api/auth/login', credentials);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers['set-cookie']).toContain('HttpOnly');
  host = cookieFrom(response);
});

afterEach(async () => {
  await app?.close();
  rmSync(directory, { recursive: true, force: true });
});

it('checks Origin, admission, session identity, and RTC grant boundaries', async () => {
  const offOrigin = await app.inject({
    method: 'POST', url: '/api/auth/login', payload: credentials, headers: { origin: 'http://localhost:9999' },
  });
  expect(offOrigin.statusCode).toBe(403);
  const path = await createRoom({ password: 'room-password-7', waitingRoom: true });
  expect((await post(path + '/start', {}, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/token')).statusCode).toBeGreaterThanOrEqual(400);
  const wrong = await post(path + '/join', { nickname: '访客', password: 'incorrect' });
  expect(wrong.statusCode).toBeGreaterThanOrEqual(400);
  const hosting = await post(path + '/join', {}, host);
  expect(hosting.statusCode, hosting.body).toBeLessThan(300);
  const invited = await post(path + '/join', { nickname: '参会学生', password: 'room-password-7' });
  expect(invited.statusCode, invited.body).toBeLessThan(300);
  const guest = cookieFrom(invited);
  const { snapshot } = invited.json<{ snapshot: Snapshot }>();
  expect(snapshot.self.status).toBe('waiting');
  expect((await post(path + '/token', {}, guest)).statusCode).toBeGreaterThanOrEqual(400);
  const manage = { action: 'admit', memberId: snapshot.self.id };
  expect((await post(path + '/manage', manage, guest)).statusCode).toBeGreaterThanOrEqual(400);
  const admitted = await post(path + '/manage', manage, host);
  expect(admitted.statusCode, admitted.body).toBeLessThan(300);
  const token = await post(path + '/token', {}, guest);
  expect(token.statusCode, token.body).toBe(200);
  const { grant } = token.json<{ grant: RtcGrant }>();
  expect(grant).toMatchObject({ mock: true, roomId: snapshot.meeting.id, userId: snapshot.self.id });
  expect(grant.expiresAt).toBeGreaterThan(Date.now());
  expect(grant.expiresAt).toBeLessThanOrEqual(Date.now() + 300_000);
  expect((await get(path + '/session', guest)).statusCode).toBe(200);
  expect((await post(path + '/manage', { action: 'remove', memberId: snapshot.self.id }, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/token', {}, guest)).statusCode).toBeGreaterThanOrEqual(400);
});

it('prevents concurrent budget oversubscription and persists the reservation across restart', async () => {
  const first = await createRoom();
  const second = await createRoom();
  const third = await createRoom();
  const fourth = await createRoom();
  const responses = await Promise.all([first, second, third, fourth].map((path) => post(path + '/start', {}, host)));
  const started = responses.filter((response) => response.statusCode < 300);
  const refused = responses.filter((response) => response.statusCode === 409);
  expect(started, responses.map((response) => response.body).join('\n')).toHaveLength(3);
  expect(refused).toHaveLength(1);
  const blocked = [first, second, third, fourth][responses.indexOf(refused[0])];
  await app.close();
  app = await buildApp(config);
  expect((await post(blocked + '/start', {}, host)).statusCode).toBe(409);
  const ended = [first, second, third, fourth][responses.indexOf(started[0])];
  expect((await post(ended + '/end', {}, host)).statusCode).toBeLessThan(300);
  expect((await post(blocked + '/start', {}, host)).statusCode).toBeLessThan(300);
});

it('grants the exclusive presentation floor atomically and enforces revocation', async () => {
  const path = await createRoom();
  expect((await post(path + '/start', {}, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/join', {}, host)).statusCode).toBeLessThan(300);
  const joined = await Promise.all(['报告人甲', '报告人乙'].map((nickname) => post(path + '/join', { nickname })));
  for (const response of joined) expect(response.statusCode, response.body).toBeLessThan(300);
  const candidates = joined.map((response) => ({
    id: response.json<{ snapshot: Snapshot }>().snapshot.self.id,
    cookie: cookieFrom(response),
  }));
  const grants = await Promise.all(candidates.map(({ id }) =>
    post(path + '/manage', { action: 'grant-share', memberId: id }, host),
  ));
  const index = grants.findIndex((result) => result.statusCode < 300);
  expect(index, grants.map((result) => result.body).join('\n')).toBeGreaterThanOrEqual(0);
  expect(grants[1 - index].statusCode).toBe(409);
  expect((await post(path + '/share/start', {}, candidates[1 - index].cookie)).statusCode).toBe(409);
  const start = await post(path + '/share/start', {}, candidates[index].cookie);
  expect(start.statusCode, start.body).toBeLessThan(300);
  expect(start.json<{ snapshot: Snapshot }>().snapshot).toMatchObject({
    presenterId: candidates[index].id, sharing: true,
  });
  const revoked = await post(path + '/manage', { action: 'revoke-share' }, host);
  expect(revoked.statusCode, revoked.body).toBeLessThan(300);
  expect(revoked.json<{ snapshot: Snapshot }>().snapshot).toMatchObject({ presenterId: null, sharing: false });
  expect((await post(path + '/share/start', {}, candidates[index].cookie)).statusCode).toBe(403);
});

it('keeps separate guest identity while accepting repeat join in the same browser', async () => {
  const path = await createRoom({ maxParticipants: 2 });
  expect((await post(path + '/start', {}, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/join', {}, host)).statusCode).toBeLessThan(300);
  const joined = await post(path + '/join', { nickname: '稳定会话' });
  expect(joined.statusCode, joined.body).toBeLessThan(300);
  const repeated = await post(path + '/join', { nickname: '稳定会话' }, cookieFrom(joined));
  expect(repeated.statusCode, repeated.body).toBeLessThan(300);
  expect(repeated.json<{ snapshot: Snapshot }>().snapshot.self.id).toBe(joined.json<{ snapshot: Snapshot }>().snapshot.self.id);
  expect((await post(path + '/join', { nickname: '第三人' })).statusCode).toBe(409);
});

it('restores a returning host and transfers moderation to an invited guest', async () => {
  const staff = { username: 'seminar-host', password: 'integration-host-password' };
  const created = await post('/api/admin/hosts', staff, host);
  expect(created.statusCode, created.body).toBe(201);
  const signedIn = await post('/api/auth/login', staff);
  expect(signedIn.statusCode, signedIn.body).toBe(200);
  host = cookieFrom(signedIn);
  const path = await createRoom({ waitingRoom: true });
  expect((await post(path + '/start', {}, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/join', {}, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/leave', {}, host)).statusCode).toBeLessThan(300);
  const returned = await post(path + '/join', {}, host);
  expect(returned.statusCode, returned.body).toBeLessThan(300);
  expect(returned.json<{ snapshot: Snapshot }>().snapshot.self).toMatchObject({ role: 'host', status: 'active' });

  const invited = await post(path + '/join', { nickname: '候补主持人' });
  expect(invited.statusCode, invited.body).toBeLessThan(300);
  const guest = cookieFrom(invited);
  const memberId = invited.json<{ snapshot: Snapshot }>().snapshot.self.id;
  expect((await post(path + '/manage', { action: 'admit', memberId }, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/manage', { action: 'transfer', memberId }, host)).statusCode).toBeLessThan(300);
  expect((await post(path + '/manage', { action: 'lock' }, host)).statusCode).toBe(403);
  expect((await post(path + '/manage', { action: 'lock' }, guest)).statusCode).toBeLessThan(300);
  expect((await get('/api/admin/apps', guest)).statusCode).toBe(401);
});

it('blocks an unapproved real media trial and keeps AppKey out of DTOs', async () => {
  await app.close();
  await expect(buildApp({...config, mode:'volcengine'})).rejects.toThrow(/Mock/);
  app = await buildApp({ ...config, databasePath:join(directory, 'real-fixture.sqlite'), mode:'volcengine' });
  host = cookieFrom(await post('/api/auth/login', credentials));
  const syntheticKey = 'unit-test-only-synthetic-rtc-key';
  const application = await post('/api/admin/apps', {
    name: '合成凭证测试', owner: '测试', providerAppId: '123456789012345678901234',
    appKey: syntheticKey, enabled: true, isDefault: true,
  }, host);
  expect(application.statusCode, application.body).toBe(201);
  expect(application.body).not.toContain(syntheticKey);
  const path = await createRoom();
  const response = await post(path + '/start', {}, host);
  expect(response.statusCode).toBe(503);
  expect(response.json()).toMatchObject({ code: 'RTC_HARD_STOP_UNVERIFIED' });
});

it('ends live meetings and preserves the audit trail when their budget is lowered', async () => {
  const path = await createRoom();
  expect((await post(path + '/start', {}, host)).statusCode).toBe(200);
  const { meeting } = (await get(path)).json<{ meeting: Meeting }>();
  const changed = await app.inject({
    method: 'PATCH', url: '/api/admin/apps/' + meeting.appId, headers: { origin, cookie: host },
    payload: { warningMinutes: 0, budgetMinutes: 1 },
  });
  expect(changed.statusCode, changed.body).toBe(200);
  expect((await get(path)).json<{ meeting: Meeting }>().meeting.state).toBe('ended');
  const audit = (await get('/api/admin/audit', host)).json<{ events: Array<{ action: string; target: string }> }>();
  expect(audit.events).toContainEqual(expect.objectContaining({ action: 'meeting.stop.budget', target: meeting.id }));
});

it('opens a launched room as its designated host without granting an account login', async () => {
  const path = await createRoom({ waitingRoom: true });
  await post(path + '/start', {}, host);
  const joined = await post(path + '/join', { nickname: '主持人' });
  const guestCookie = cookieFrom(joined);
  const memberId = joined.json().snapshot.self.id;
  await post(path + '/manage', { action: 'admit', memberId }, host);
  await post(path + '/manage', { action: 'transfer', memberId }, host);
  const ticket = randomBytes(32).toString('base64url');
  expect((await post('/api/launcher/enter', { ticket })).statusCode).toBe(404);
  await app.close();
  let pending = true;
  app = await buildApp(config, { consumeEntry(value) {
    if (!pending || value !== ticket) return;
    pending = false;
    return { room: path.split('/').at(-1)!, guestToken: guestCookie.split('=')[1] };
  } });
  const crossSite = await app.inject({ method: 'POST', url: '/api/launcher/enter',
    payload: { ticket }, headers: { origin: 'https://example.net' } });
  expect(crossSite.statusCode).toBe(403);
  const claimed = await post('/api/launcher/enter', { ticket });
  expect(claimed.statusCode).toBe(200);
  const browserCookie = cookieFrom(claimed);
  expect((await get(path + '/session', browserCookie)).json().snapshot.self.role).toBe('host');
  expect((await get('/api/admin/apps', browserCookie)).statusCode).toBe(401);
  expect((await post('/api/launcher/enter', { ticket })).statusCode).toBe(403);
});

it('backs up and closes only ended reservations without outstanding grants', async () => {
  const {DatabaseSync} = await import('node:sqlite');
  const {readdirSync} = await import('node:fs');
  const path = await createRoom();
  await post(path + '/start', {}, host);
  await post(path + '/end', {}, host);
  const id = path.split('/').at(-1)!;
  const db = new DatabaseSync(config.databasePath);
  try {
    db.prepare('UPDATE billing_reservations SET closedAt=NULL WHERE meetingId=?').run(id);
    const {appId} = db.prepare('SELECT appId FROM billing_reservations WHERE meetingId=?').get(id)!;
    const endpoint = '/api/admin/apps/' + appId + '/repair';
    expect((await post(endpoint, {}, host)).statusCode).toBe(400);
    const now = Date.now();
    db.prepare('INSERT INTO billing_exposures VALUES (?,?,?,?)').run(id, 'fixture', now, now+60000);
    expect((await post(endpoint, {confirm:true}, host)).json().count).toBe(0);
    db.prepare('UPDATE billing_exposures SET startsAt=?,endsAt=? WHERE meetingId=?').run(now-60000, now, id);
    expect((await post(endpoint, {confirm:true}, host)).json().count).toBe(1);
    expect(readdirSync(join(directory,'backups'))).toHaveLength(1);
    expect((await post(endpoint, {confirm:true}, host)).json().count).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM billing_exposures WHERE meetingId=?').get(id)?.n).toBe(1);
  } finally { db.close(); }
});

it('rolls back immediate creation on budget denial without closing the management API', async () => {
  const before = (await get('/api/meetings', host)).json().meetings;
  const response = await post('/api/meetings', {name:'预算不足样例', startImmediately:true,
    durationMinutes:180, maxParticipants:100}, host);
  expect(response.statusCode).toBe(409);
  expect(response.json().error).toContain('本地月度预算不足');
  expect((await get('/api/meetings', host)).json().meetings).toEqual(before);
  expect((await get('/api/admin/apps', host)).json().apps[0].billing.reservedMinutes).toBe(0);
});

it('recovers an abandoned launcher room after the persisted host-entry deadline', async () => {
  const response = await post('/api/meetings', {name:'超时样例', durationMinutes:3,
    maxParticipants:2, startImmediately:true, waitForHost:true}, host);
  expect(response.statusCode).toBe(201);
  const id = response.json().meeting.id;
  await app.close();
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(config.databasePath);
  db.prepare('UPDATE launcher_pending SET deadline=? WHERE room_id=?').run(Date.now()-1,id);
  db.close();
  app = await buildApp(config);
  expect((await get('/api/meetings/'+id)).json().meeting.state).toBe('ended');
  expect((await get('/api/admin/apps',host)).json().apps[0].billing.reservedMinutes).toBe(0);
});

it('opens bounded instant meetings with exhausted local budget and keeps enforcing seats and expiry', async () => {
  const endpoint = '/api/launcher/meetings';
  const plan = { name: '讨论班', maxParticipants: 12, durationMinutes: 180 };
  expect((await post(endpoint, plan, host)).statusCode).toBe(404);
  await app.close();
  app = await buildApp({ ...config, secure: true }, { instantLauncher: true });
  const appId = (await get('/api/admin/apps', host)).json().apps[0].id;
  const policy = await app.inject({ method: 'PATCH', url: '/api/admin/apps/' + appId,
    headers: {origin, cookie:host}, payload: {warningMinutes: 0, budgetMinutes: 0} });
  expect(policy.statusCode).toBe(200);
  expect((await post(endpoint, plan)).statusCode).toBe(401);
  for (const invalid of [{maxParticipants: 13}, {durationMinutes: 181}]) {
    expect((await post(endpoint, {...plan, ...invalid}, host)).statusCode).toBe(400);
  }
  const response = await post(endpoint, plan, host);
  expect(response.statusCode, response.body).toBe(201);
  const meeting = response.json().meeting;
  expect(meeting.endsAt - meeting.startedAt).toBe(180 * 60_000);
  const room = '/api/meetings/' + meeting.id;
  await post(room + '/join', {}, host);
  await get(room + '/session', host);
  for (let seat = 1; seat < 12; seat++) {
    expect((await post(room + '/join', {nickname: '同学' + seat})).statusCode).toBe(200);
  }
  expect((await post(room + '/join', {nickname: '候补'})).statusCode).toBe(409);
  expect((await post(room + '/token', {}, host)).statusCode).toBe(200);
  await app.close();
  app = await buildApp({ ...config, secure: true }, { instantLauncher: true });
  expect((await post(room + '/token', {}, host)).statusCode).toBe(200);
  const billing = (await get('/api/admin/apps', host)).json().apps[0].billing;
  expect(billing.reservedMinutes).toBe(0);
  expect(billing.committedMinutes).toBeGreaterThan(0);
  const clock = vi.spyOn(Date, 'now');
  try {
    clock.mockReturnValue(meeting.endsAt - 30_000);
    expect((await post(room + '/token', {}, host)).json().grant.expiresAt).toBe(Math.floor(meeting.endsAt / 1000) * 1000);
    clock.mockReturnValue(meeting.endsAt);
    expect((await post(room + '/token', {}, host)).json().code).toBe('MEETING_ENDED');
  } finally {
    clock.mockRestore();
  }
  expect((await post(room + '/end', {}, host)).statusCode).toBe(200);
  expect((await post(endpoint, plan, host)).statusCode).toBe(201);
});
