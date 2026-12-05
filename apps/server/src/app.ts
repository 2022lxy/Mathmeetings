import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookies from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { BillingError, BillingGuard } from '../../../packages/billing/src/index.ts';
import type { Account } from '../../../packages/shared/src/index.ts';
import { AdminService, accountDTO } from './admin.ts';
import type { ServerConfig } from './config.ts';
import { MeetingService, type Identity } from './meetings.ts';
import { RtcManagement } from './rtc-management.ts';
import { ApiError, type SessionRow, type StaffRow, Store, identifier, nowMs, object, randomId, sessionHash, sessionToken, verifyPassword, word } from './store.ts';

const STAFF_COOKIE = 'mathmeeting_staff';
const GUEST_COOKIE = 'mathmeeting_guest';
const STAFF_TTL = 12 * 60 * 60 * 1000;
const GUEST_TTL = 7 * 24 * 60 * 60 * 1000;
const noSecretHeaders = ['req.headers.cookie', 'req.headers.authorization', 'res.headers.set-cookie'];
const writeMethods = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const rate = (max: number, timeWindow = '1 minute') => ({ config: { rateLimit: { max, timeWindow } } });

export async function buildApp(config: ServerConfig, options: {
  instantLauncher?: boolean;
  onMeetingEnded?: (room: string) => void;
  finishRtcOnClose?: boolean;
  consumeEntry?: (ticket: string) => { guestToken: string; room: string } | undefined;
  onHostSession?: (room: string, guestToken: string | undefined) => void;
} = {}) {
  const app = Fastify({
    logger: { level: 'warn', redact: noSecretHeaders },
    bodyLimit: 24_000,
    requestTimeout: 30_000,
    trustProxy: config.trustProxy ? (_ip: string, hop: number) => hop === 0 : false,
  });
  const store = new Store(config.databasePath, config.key, config.mode);
  const rtc = new RtcManagement(store);
  const billing = new BillingGuard(store.db, (appId) => {
    const policy = store.get<{ free_minutes: number; warning_minutes: number; budget_minutes: number; allow_overage: number }>(
      'SELECT free_minutes,warning_minutes,budget_minutes,allow_overage FROM rtc_apps WHERE id = ?', appId);
    if (!policy) throw new ApiError(503, 'BUDGET_UNAVAILABLE', '无法确认应用剩余预算。');
    return { freeMinutes: policy.free_minutes, warningMinutes: policy.warning_minutes, budgetMinutes: policy.budget_minutes,
      allowOverage: Boolean(policy.allow_overage) };
  }, (appId, month) => rtc.confirmedUsage(appId, month));
  const admin = new AdminService(store, config, billing);
  try {
    await admin.seed();
  } catch (error) {
    store.db.close();
    throw error;
  }
  const meetings = new MeetingService(store, config, admin, billing, rtc);
  await app.register(cookies);
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: 1024 } });

  const cookieOptions = { path: '/', get secure() { return config.secure; }, httpOnly: true, sameSite: 'strict' as const };
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/api/')) {
      reply.header('Cache-Control', 'no-store');
      if (process.env.MATHMEETING_INSTANT === '1' && !config.secure && request.method === 'POST' &&
          /^\/api\/meetings(?:$|\/[^/?]+\/(?:start|join|token)(?:$|\?))/.test(request.url)) {
        throw new ApiError(503, 'PUBLIC_OFFLINE', '公网线路尚未验证。请在本机启动页重新连接。');
      }
      if ((writeMethods.has(request.method) || request.headers.upgrade?.toLowerCase() === 'websocket') &&
        request.headers.origin !== config.origin) {
        throw new ApiError(403, 'ORIGIN_INVALID', '登录或操作请求的来源与本次会议地址不符。请从本次启动窗口或最新的邀请链接进入。');
      }
    }
  });
  app.addHook('onSend', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    if (config.secure) reply.header('Strict-Transport-Security', 'max-age=31536000');
    reply.header('Permissions-Policy', 'camera=(), microphone=(self), display-capture=(self), speaker-selection=(self)');
    reply.header('Content-Security-Policy', [
      "default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'",
      "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
      "img-src 'self' data: blob:", "worker-src 'self' blob:", "media-src 'self' blob:",
      "connect-src 'self' https: wss:", "form-action 'self'",
    ].join('; '));
  });

  app.setErrorHandler((error, request, reply) => {
    const status = error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode : 500;
    if (status >= 500 && !(error instanceof ApiError)) {
      request.log.error({ type: error instanceof Error ? error.name : 'Error', status }, 'MathMeeting request failed');
    }
    if (error instanceof ApiError) return reply.code(status).send({ error: error.message, code: error.code });
    if (error instanceof BillingError) return reply.code(409).send({ error: error.message, code: 'BUDGET_EXCEEDED' });
    if (status === 429) return reply.code(429).send({ error: '操作过于频繁，请稍后重试。', code: 'RATE_LIMIT' });
    if (status < 500) return reply.code(status).send({ error: '请求无效。', code: 'INVALID_REQUEST' });
    return reply.code(500).send({ error: '服务器暂时无法处理此操作。', code: 'SERVER_ERROR' });
  });

  function getSession(token: string | undefined, staff: boolean) {
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    return store.get<SessionRow>(`SELECT id, account_id, expires_at FROM sessions
      WHERE token_hash = ? AND expires_at > ? AND (account_id IS NOT NULL) = ?`, sessionHash(token), nowMs(), Number(staff));
  }

  function identity(client: Record<string, string | undefined>): Identity {
    const staff = getSession(client[STAFF_COOKIE], true);
    const row = staff?.account_id && store.get<StaffRow>('SELECT * FROM accounts WHERE id = ? AND enabled = 1', staff.account_id);
    const guest = getSession(client[GUEST_COOKIE], false);
    return { account: row ? accountDTO(row) : null, guestId: guest?.id };
  }

  function addSession(reply: FastifyReply, accountId: string | null) {
    const token = sessionToken();
    const ttl = accountId ? STAFF_TTL : GUEST_TTL;
    const id = randomId();
    store.run('INSERT INTO sessions VALUES (?,?,?,?)', id, sessionHash(token), accountId, nowMs() + ttl);
    reply.setCookie(accountId ? STAFF_COOKIE : GUEST_COOKIE, token, { ...cookieOptions, maxAge: ttl / 1000 });
    return id;
  }

  function revokeSession(token: string | undefined) {
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) store.run('DELETE FROM sessions WHERE token_hash = ?', sessionHash(token));
  }

  function account(request: FastifyRequest, administrator = false): Account {
    const user = identity(request.cookies).account;
    if (!user) throw new ApiError(401, 'LOGIN_REQUIRED', '请先登录。');
    if (administrator && user.role !== 'admin') throw new ApiError(403, 'ADMIN_REQUIRED', '此操作需要管理员权限。');
    return user;
  }

  const idFrom = (request: FastifyRequest) => identifier(object(request.params).id, '编号');
  type Connection = {
    socket: WebSocket;
    cookies: Record<string, string | undefined>;
    memberId: string;
  };
  const connections = new Map<string, Set<Connection>>();
  function sendSnapshot(id: string, client: Connection) {
    if (client.socket.readyState !== 1) return;
    if (client.socket.bufferedAmount > 512_000) {
      client.socket.close(1013, 'reconnect');
      return;
    }
    try {
      const snapshot = meetings.snapshot(id, identity(client.cookies));
      client.socket.send(JSON.stringify({ type: 'snapshot', snapshot }));
      if (snapshot.self.status === 'removed' || snapshot.self.status === 'denied') client.socket.close(1008, 'removed');
    } catch {
      client.socket.close(1008, 'session');
    }
  }

  function publish(id: string) {
    for (const connection of connections.get(id) ?? []) sendSnapshot(id, connection);
  }

  app.get('/api/health', async (_request, reply) => {
    store.get('SELECT 1');
    if (config.launchId) reply.header('x-mathmeeting-launch-id', config.launchId);
    return { ok: true };
  });
  const launchId = config.launchId;
  if (launchId) {
    app.get('/api/health/socket', {websocket:true}, socket => {
      socket.send(launchId);
      socket.close();
    });
  }
  if (options.consumeEntry) {
    app.post('/api/launcher/enter', rate(30), async (request, reply) => {
      const ticket = word(object(request.body).ticket, '主持人入口', 43, 43);
      const entry = options.consumeEntry?.(ticket);
      const session = entry && getSession(entry.guestToken, false);
      if (!entry || !session || meetings.row(entry.room).state !== 'live' ||
          meetings.snapshot(entry.room, { account: null, guestId: session.id }).self.role !== 'host') {
        throw new ApiError(403, 'LAUNCH_EXPIRED', '主持人入口已使用或过期。');
      }
      reply.setCookie(GUEST_COOKIE, entry.guestToken, { ...cookieOptions, maxAge: GUEST_TTL / 1000 });
      return { room: entry.room };
    });
  }
  app.get('/api/auth/me', async (request) => ({ account: identity(request.cookies).account, origin: config.origin }));
  app.post('/api/auth/login', rate(8), async (request, reply) => {
    const data = object(request.body);
    const name = word(data.username, '账号', 1, 48);
    const password = word(data.password, '密码', 1, 128, false);
    const user = store.get<StaffRow>('SELECT * FROM accounts WHERE username = ?', name);
    const matches = await verifyPassword(password, user?.pass_hash ?? null);
    if (!matches || !user?.enabled) throw new ApiError(401, 'INVALID_CREDENTIALS', '账号或密码不正确。');
    store.transaction(() => {
      const current = store.get<StaffRow>('SELECT * FROM accounts WHERE id = ?', user.id);
      if (!current?.enabled || current.pass_hash !== user.pass_hash) {
        throw new ApiError(401, 'INVALID_CREDENTIALS', '账号或密码不正确。');
      }
      revokeSession(request.cookies[STAFF_COOKIE]);
      addSession(reply, user.id);
      store.audit(user.username, 'session.login', user.id);
    });
    return { account: accountDTO(user) };
  });
  app.post('/api/auth/logout', async (request, reply) => {
    revokeSession(request.cookies[STAFF_COOKIE]);
    reply.clearCookie(STAFF_COOKIE, cookieOptions);
    for (const id of connections.keys()) publish(id);
    return { ok: true };
  });

  app.get('/api/apps', async (request) => ({ apps: admin.apps(account(request)) }));
  app.get('/api/admin/apps', async (request) => ({ apps: admin.apps(account(request, true), true) }));
  app.post('/api/admin/apps', async (request, reply) =>
    reply.code(201).send({ app: admin.upsert(account(request, true), request.body) }));
  app.patch('/api/admin/apps/:id', async (request) => {
    const changed = admin.upsert(account(request, true), request.body, idFrom(request));
    tick();
    return { app: changed };
  });
  app.post('/api/admin/apps/:id/test-usage', rate(3), async request =>
    rtc.testUsageAccess(idFrom(request), account(request, true).username));
  app.post('/api/admin/apps/:id/repair', rate(6), async request =>
    admin.repairReservations(account(request, true), idFrom(request), request.body));
  app.get('/api/admin/hosts', async (request) => {
    account(request, true);
    return { hosts: admin.hosts() };
  });
  app.post('/api/admin/hosts', rate(12), async (request, reply) =>
    reply.code(201).send({ host: await admin.createHost(account(request, true), request.body) }));
  app.patch('/api/admin/hosts/:id', rate(12), async (request) =>
    ({ host: await admin.updateHost(account(request, true), idFrom(request), request.body) }));
  app.get('/api/admin/settings', async (request) => {
    account(request, true);
    return admin.settings();
  });
  app.patch('/api/admin/settings', async (request) => admin.saveSettings(account(request, true), request.body));
  app.get('/api/admin/audit', async (request) => {
    account(request, true);
    return { events: admin.audit() };
  });

  if (options.instantLauncher) {
    app.post('/api/launcher/meetings', rate(15), async (request, reply) => {
      if (!config.secure) throw new ApiError(503, 'PUBLIC_OFFLINE', '公网线路尚未验证。');
      return reply.code(201).send({ meeting: await meetings.create(account(request, true), request.body, true) });
    });
  }
  app.get('/api/meetings', async (request) => ({ meetings: meetings.list(account(request)) }));
  app.post('/api/meetings', rate(15), async (request, reply) =>
    reply.code(201).send({ meeting: await meetings.create(account(request), request.body) }));
  app.get('/api/meetings/:id', async (request) => ({ meeting: meetings.publicMeeting(idFrom(request)) }));
  app.post('/api/meetings/:id/start', async (request) => ({ meeting: meetings.start(idFrom(request), identity(request.cookies)) }));
  app.post('/api/meetings/:id/end', async (request) => {
    const id = idFrom(request);
    const meeting = meetings.end(id, identity(request.cookies));
    options.onMeetingEnded?.(id);
    publish(id);
    void runVendor();
    return { meeting };
  });
  app.post('/api/meetings/:id/join', rate(35), async (request, reply) => {
    const id = idFrom(request);
    meetings.row(id);
    const user = identity(request.cookies);
    if (!user.account && !user.guestId) user.guestId = addSession(reply, null);
    const snapshot = await meetings.join(id, user, request.body);
    publish(id);
    return { snapshot };
  });
  app.get('/api/meetings/:id/session', async (request) => {
    const id = idFrom(request);
    const snapshot = meetings.snapshot(id, identity(request.cookies));
    if (snapshot.meeting.state === 'live' && snapshot.self.role === 'host' && snapshot.self.status === 'active') {
      store.run('DELETE FROM launcher_pending WHERE room_id=?', id);
      options.onHostSession?.(id, request.cookies[GUEST_COOKIE]);
    }
    return { snapshot };
  });
  app.post('/api/meetings/:id/token', rate(70), async (request) =>
    ({ grant: meetings.token(idFrom(request), identity(request.cookies)) }));
  app.post('/api/meetings/:id/heartbeat', async (request) =>
    ({ snapshot: meetings.heartbeat(idFrom(request), identity(request.cookies)) }));
  app.post('/api/meetings/:id/leave', async (request) => {
    const id = idFrom(request);
    const result = meetings.leave(id, identity(request.cookies));
    publish(id);
    return result;
  });
  for (const action of ['chat', 'hand', 'share/request', 'share/start', 'share/release']) {
    app.post('/api/meetings/:id/' + action, rate(action === 'chat' ? 60 : 90), async (request) => {
      const id = idFrom(request);
      const snapshot = meetings.memberAction(id, identity(request.cookies), action, request.body);
      publish(id);
      return { snapshot };
    });
  }
  app.post('/api/meetings/:id/manage', async (request) => {
    const id = idFrom(request);
    const result = meetings.manage(id, identity(request.cookies), request.body);
    publish(id);
    void runVendor();
    return result;
  });
  app.get('/api/meetings/:id/events', {
    ...rate(90),
    websocket: true,
    preValidation(request, _reply, done) {
      try {
        const id = idFrom(request);
        const { self } = meetings.snapshot(id, identity(request.cookies));
        if (self.status === 'denied' || self.status === 'removed') throw new ApiError(403, 'REMOVED', '该会话已被移除。');
        const current = [...(connections.get(id) ?? [])].filter((client) => client.memberId === self.id);
        if (current.length >= 4) throw new ApiError(429, 'TOO_MANY_SOCKETS', '此会话的连接过多。');
        done();
      } catch (error) {
        done(error as Error);
      }
    },
  }, (socket, request) => {
    const id = idFrom(request);
    const member = meetings.member(id, identity(request.cookies));
    if (!member) {
      socket.close(1008, 'session');
      return;
    }
    const room = connections.get(id) ?? new Set<Connection>();
    const connection = { socket, cookies: request.cookies, memberId: member.id };
    room.add(connection);
    connections.set(id, room);
    const remove = () => {
      room.delete(connection);
      if (!room.size && connections.get(id) === room) connections.delete(id);
    };
    socket.on('close', remove);
    socket.on('error', remove);
    socket.on('message', () => socket.close(1008, 'read only'));
    sendSnapshot(id, connection);
  });

  if (existsSync(join(config.webDist, 'index.html'))) {
    await app.register(staticFiles, { root: config.webDist, wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      if ((request.method === 'GET' || request.method === 'HEAD') && !request.url.startsWith('/api/') &&
        !request.url.split('?')[0].includes('.')) return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
      return reply.code(404).send({ error: '未找到资源。', code: 'NOT_FOUND' });
    });
  } else {
    app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: '未找到资源。', code: 'NOT_FOUND' }));
  }

  async function runVendor() {
    if (config.mode !== 'volcengine') return;
    try {
      await rtc.run();
    } catch {
      app.log.error('RTC management pass failed');
    }
  }

  function tick() {
    try {
      const changed = meetings.sweep(nowMs());
      if (options.onMeetingEnded) {
        for (const id of changed) if (meetings.row(id).state === 'ended') options.onMeetingEnded(id);
      }
      for (const id of connections.keys()) publish(id);
    } catch {
      app.log.error('Meeting maintenance pass failed');
    }
    void runVendor();
  }

  tick();
  const timer = setInterval(tick, 10000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    try {
      try {
        if (options.finishRtcOnClose && config.mode === 'volcengine') {
          meetings.finishLiveRtcMeetings(nowMs());
          await runVendor();
          await runVendor();
        }
      } finally {
        await rtc.close();
      }
    } finally {
      store.db.close();
    }
  });
  return app;
}
