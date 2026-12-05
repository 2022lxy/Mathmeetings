import type { Account, Meeting, Member, Message, RtcGrant, Snapshot } from '../../../packages/shared/src/index.ts';
import type { BillingGuard } from '../../../packages/billing/src/index.ts';
import { signRtcToken } from '../../../packages/rtc-provider/server.ts';
import type { AdminService } from './admin.ts';
import type { ServerConfig } from './config.ts';
import { ApiError, Store, type MeetingRow, type MemberRow, checkbox, hashPassword, identifier, integer, nowMs, object, randomId, verifyPassword, word } from './store.ts';

export type Identity = { account: Account | null; guestId?: string };
type StopQueue = { queueStop(versionId: string, meetingId: string, memberId?: string): boolean };
const onlineWindow = 60000;

const meetingDTO = (row: MeetingRow): Meeting => ({
  id: row.id, name: row.name, appId: row.app_id, startsAt: row.starts_at,
  durationMinutes: row.duration_minutes, maxParticipants: row.max_participants,
  waitingRoom: Boolean(row.waiting_room), allowShareRequests: Boolean(row.allow_share_requests),
  hasPassword: Boolean(row.pass_hash), state: row.state, startedAt: row.started_at,
  endsAt: row.ends_at, endedAt: row.ended_at, locked: Boolean(row.locked),
});

const memberDTO = (row: MemberRow, meeting: MeetingRow, now: number): Member => ({
  id: row.id, nickname: row.nickname, role: row.id === meeting.host_member_id ? 'host' : 'participant',
  status: row.status, online: row.status === 'active' && row.seen_at > now - onlineWindow,
  handRaised: Boolean(row.hand_raised), shareRequested: Boolean(row.share_requested), muteRevision: row.mute_revision,
});

export class MeetingService {
  constructor(private readonly store: Store, private readonly config: ServerConfig,
    private readonly admin: AdminService, private readonly billing: BillingGuard, private readonly management: StopQueue) {}

  row(id: string) {
    const meeting = this.store.get<MeetingRow>('SELECT * FROM meetings WHERE id = ?', id);
    if (!meeting) throw new ApiError(404, 'MEETING_NOT_FOUND', '未找到该会议。');
    return meeting;
  }

  publicMeeting(id: string) {
    return meetingDTO(this.row(id));
  }

  list(account: Account) {
    return this.store.all<MeetingRow>(`SELECT DISTINCT m.* FROM meetings m LEFT JOIN participants p ON p.id = m.host_member_id
      WHERE ? = 'admin' OR m.creator_id = ? OR p.account_id = ? ORDER BY m.starts_at DESC LIMIT 200`,
    account.role, account.id, account.id).map(meetingDTO);
  }

  async create(account: Account, body: unknown, instant = false) {
    const input = object(body);
    const name = word(input.name, '会议名称', 1, 120);
    const now = nowMs();
    const startsAt = integer(input.startsAt ?? now, '会议开始时间', now - 60000, now + 365 * 86400000);
    const maxDuration = instant ? 180 : this.admin.settings().maxDurationMinutes;
    const duration = integer(input.durationMinutes ?? Math.min(150, maxDuration), '会议时长', 1, maxDuration);
    const capacity = integer(input.maxParticipants ?? (instant ? 12 : 15), '人数上限', 2, instant ? 12 : 100);
    const waiting = checkbox(input.waitingRoom ?? false, '等候室');
    const share = checkbox(input.allowShareRequests ?? true, '允许申请共享');
    const password = input.password === undefined || input.password === '' ? null
      : await hashPassword(word(input.password, '会议密码', 1, 128, false));
    const appId = input.appId === undefined || input.appId === '' ? undefined : identifier(input.appId, 'RTC 应用 ID');
    return this.store.transaction(() => {
      if (!this.store.get('SELECT id FROM accounts WHERE id = ? AND enabled = 1', account.id)) {
        throw new ApiError(401, 'LOGIN_REQUIRED', '请重新登录。');
      }
      const app = this.admin.permittedApp(account, appId);
      const id = randomId();
      this.store.run(`INSERT INTO meetings (id, name, creator_id, app_id, app_version_id, starts_at, duration_minutes,
        max_participants, pass_hash, waiting_room, allow_share_requests) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id, name, account.id, app.id, app.current_version_id, startsAt, duration, capacity, password, Number(waiting), Number(share));
      this.store.audit(account.username, 'meeting.create', id);
      if (instant || input.startImmediately === true) {
        if (instant || input.waitForHost === true) this.store.run('INSERT INTO launcher_pending VALUES (?,?)', id, now + 120_000);
        return this.startInTransaction(id, {account}, instant);
      }
      return this.publicMeeting(id);
    });
  }

  member(id: string, identity: Identity) {
    if (identity.account) {
      const staffMember = this.store.get<MemberRow>('SELECT * FROM participants WHERE meeting_id = ? AND account_id = ?', id, identity.account.id);
      if (staffMember) return staffMember;
    }
    if (identity.guestId) return this.store.get<MemberRow>('SELECT * FROM participants WHERE meeting_id = ? AND guest_id = ?', id, identity.guestId);
  }

  private requireMember(id: string, identity: Identity) {
    const member = this.member(id, identity);
    if (!member) throw new ApiError(401, 'NO_SESSION', '请先加入会议。');
    return member;
  }

  private activeMember(id: string, identity: Identity) {
    const member = this.requireMember(id, identity);
    if (member.status === 'removed' || member.status === 'denied') throw new ApiError(403, 'REMOVED', '此会话已被会议主持人移除或拒绝。');
    if (member.status !== 'active') throw new ApiError(409, 'NOT_ADMITTED', '当前会话尚未进入会议。');
    return member;
  }

  private requireLive(row: MeetingRow) {
    if (row.state === 'ended' || (row.ends_at !== null && row.ends_at <= nowMs())) {
      throw new ApiError(409, 'MEETING_ENDED', '会议已结束。');
    }
    if (row.state !== 'live') throw new ApiError(409, 'MEETING_NOT_LIVE', '会议尚未开始。');
  }

  private canManage(meeting: MeetingRow, identity: Identity) {
    if (identity.account?.role === 'admin') return true;
    if (meeting.host_member_id) {
      const member = this.member(meeting.id, identity);
      return member?.status === 'active' && member.id === meeting.host_member_id;
    }
    return identity.account?.id === meeting.creator_id;
  }

  private requireManage(meeting: MeetingRow, identity: Identity) {
    if (!this.canManage(meeting, identity)) throw new ApiError(403, 'HOST_REQUIRED', '此操作需要主持人权限。');
  }

  private actor(identity: Identity, member?: MemberRow) {
    return identity.account?.username ?? member?.id ?? 'system';
  }

  start(id: string, identity: Identity) {
    return this.store.transaction(() => this.startInTransaction(id, identity));
  }

  private startInTransaction(id: string, identity: Identity, instant = false) {
    const meeting = this.row(id);
    this.requireManage(meeting, identity);
    if (meeting.state === 'live') return meetingDTO(meeting);
    if (meeting.state === 'ended') throw new ApiError(409, 'MEETING_ENDED', '会议已结束。');
    const now = nowMs();
    if (meeting.starts_at > now + 15 * 60000) throw new ApiError(409, 'TOO_EARLY', '预约会议可提前 15 分钟开始。');
    const app = this.admin.app(meeting.app_id);
    if (!app?.enabled || app.mode !== this.config.mode) throw new ApiError(409, 'NO_RTC_APP', '会议绑定的 RTC 应用已停用或不匹配当前模式。');
    if (identity.account) this.admin.permittedApp(identity.account, app.id);
    this.authorizeRealMedia();
    if (!instant && meeting.duration_minutes > this.admin.settings().maxDurationMinutes) {
      throw new ApiError(409, 'DURATION_LIMIT', '该预约已超出当前最长会议时长。');
    }
    const endsAt = now + meeting.duration_minutes * 60000;
    this.billing.reserve({ meetingId: id, appId: app.id, startsAt: now, endsAt, maxParticipants: meeting.max_participants }, now, instant);
    this.store.run("UPDATE meetings SET state = 'live', started_at = ?, ends_at = ? WHERE id = ?", now, endsAt, id);
    this.store.audit(this.actor(identity), 'meeting.start', id, now);
    return this.publicMeeting(id);
  }

  private endRow(meeting: MeetingRow, at: number, actor: string) {
    if (meeting.state === 'ended') return;
    this.store.run("UPDATE meetings SET state = 'ended', ended_at = ?, presenter_id = NULL, sharing = 0 WHERE id = ?", at, meeting.id);
    if (meeting.state === 'live') {
      this.billing.release(meeting.id, at);
      if (!this.management.queueStop(meeting.app_version_id, meeting.id) && this.config.mode === 'volcengine') {
        this.store.audit(actor, 'rtc_stop_not_configured', meeting.id, at);
      }
    }
    this.store.run('DELETE FROM launcher_pending WHERE room_id=?', meeting.id);
    this.store.audit(actor, 'meeting.end', meeting.id, at);
  }

  end(id: string, identity: Identity) {
    return this.store.transaction(() => {
      const meeting = this.row(id);
      this.requireManage(meeting, identity);
      this.endRow(meeting, Math.min(nowMs(), meeting.ends_at ?? Infinity), this.actor(identity, this.member(id, identity)));
      return this.publicMeeting(id);
    });
  }

  async join(id: string, identity: Identity, body: unknown) {
    const input = object(body);
    const current = this.row(id);
    const existing = this.member(id, identity);
    const privileged = this.canManage(current, identity) || existing?.id === current.host_member_id;
    if (!privileged && !existing && current.pass_hash) {
      const supplied = word(input.password ?? '', '会议密码', 0, 128, false);
      if (!await verifyPassword(supplied, current.pass_hash)) throw new ApiError(403, 'WRONG_PASSWORD', '会议密码不正确。');
    }
    const nickname = existing?.nickname ?? word(input.nickname || (privileged ? identity.account?.username : ''), '昵称', 1, 40);
    return this.store.transaction(() => {
      const meeting = this.row(id);
      this.requireLive(meeting);
      const previous = this.member(id, identity);
      if (previous?.status === 'removed' || previous?.status === 'denied') {
        throw new ApiError(403, 'REMOVED', '此会话已被会议主持人移除或拒绝。');
      }
      if (previous?.status === 'active' || previous?.status === 'waiting') {
        const now = nowMs();
        if (previous.status === 'active' && previous.seen_at <= now - onlineWindow) {
          this.checkCapacity(meeting, previous.id, now);
        }
        this.store.run('UPDATE participants SET seen_at = ? WHERE id = ?', now, previous.id);
        return this.snapshot(id, identity);
      }
      const canManage = this.canManage(meeting, identity) || previous?.id === meeting.host_member_id;
      if (meeting.locked && !canManage) throw new ApiError(409, 'MEETING_LOCKED', '会议已锁定。');
      const now = nowMs();
      const status = !canManage && meeting.waiting_room ? 'waiting' : 'active';
      const memberId = previous?.id ?? randomId();
      const initialHost = !meeting.host_member_id && identity.account?.id === meeting.creator_id;
      if (status === 'active') this.checkCapacity(meeting, memberId, now, initialHost);
      else {
        const waiting = this.store.get<{ n: number }>("SELECT count(*) AS n FROM participants WHERE meeting_id = ? AND status = 'waiting' AND seen_at > ?", id, now - onlineWindow);
        if ((waiting?.n ?? 0) >= meeting.max_participants * 2) throw new ApiError(409, 'WAITING_ROOM_FULL', '等候室已满。');
      }
      if (previous) this.store.run('UPDATE participants SET status = ?, seen_at = ? WHERE id = ?', status, now, memberId);
      else this.store.run('INSERT INTO participants(id,meeting_id,account_id,guest_id,nickname,status,seen_at) VALUES (?,?,?,?,?,?,?)',
        memberId, id, identity.account?.id ?? null, identity.account ? null : identity.guestId ?? null, nickname, status, now);
      if (initialHost) {
        this.store.run('UPDATE meetings SET host_member_id = ? WHERE id = ?', memberId, id);
      }
      return this.snapshot(id, identity);
    });
  }

  private checkCapacity(meeting: MeetingRow, memberId: string, now: number, initialHost = false) {
    const guests = this.store.get<{ n: number }>(`SELECT count(*) AS n FROM participants WHERE meeting_id = ? AND id <> ?
      AND id <> ? AND status = 'active' AND seen_at > ?`, meeting.id, memberId, meeting.host_member_id ?? '', now - onlineWindow);
    const hostSeat = initialHost || memberId === meeting.host_member_id ? 0 : 1;
    if ((guests?.n ?? 0) + hostSeat >= meeting.max_participants) {
      throw new ApiError(409, 'MEETING_FULL', '会议人数已满。');
    }
  }

  snapshot(id: string, identity: Identity): Snapshot {
    const row = this.row(id);
    const self = this.requireMember(id, identity);
    const now = nowMs();
    const visible = self.status === 'active';
    const host = visible && this.canManage(row, identity);
    const members = visible ? this.store.all<MemberRow>(`SELECT * FROM participants WHERE meeting_id = ?
      AND (status = 'active' OR (status = 'waiting' AND ? = 1 AND seen_at > ?)) ORDER BY rowid`,
    id, Number(host), now - onlineWindow).map((member) => memberDTO(member, row, now)) : [];
    const messages = visible ? this.store.all<Message>(`SELECT id, member_id AS memberId, nickname, text, sent_at AS sentAt
      FROM messages WHERE meeting_id = ? ORDER BY id DESC LIMIT 100`, id).reverse() : [];
    return {
      meeting: meetingDTO(row), self: memberDTO(self, row, now), members, messages,
      presenterId: visible ? row.presenter_id : null, sharing: visible && Boolean(row.sharing),
      vendorHardStopAvailable: Boolean(this.admin.version(row.app_version_id).management_credentials ||
        this.admin.app(row.app_id)?.management_credentials),
    };
  }

  heartbeat(id: string, identity: Identity) {
    const meeting = this.row(id);
    this.requireLive(meeting);
    const member = this.requireMember(id, identity);
    if (member.status === 'removed' || member.status === 'denied') throw new ApiError(403, 'REMOVED', '此会话已被会议主持人移除或拒绝。');
    if (member.status !== 'waiting' && member.status !== 'active') throw new ApiError(409, 'NOT_ADMITTED', '当前会话尚未进入会议。');
    const now = nowMs();
    if (member.status === 'active' && member.seen_at <= now - onlineWindow) this.checkCapacity(meeting, member.id, now);
    this.store.run('UPDATE participants SET seen_at = ? WHERE id = ?', now, member.id);
    return this.snapshot(id, identity);
  }

  leave(id: string, identity: Identity) {
    return this.store.transaction(() => {
      const meeting = this.row(id);
      const member = this.requireMember(id, identity);
      if (member.status === 'active' || member.status === 'waiting') {
        this.store.run("UPDATE participants SET status = 'left', hand_raised = 0, share_requested = 0 WHERE id = ?", member.id);
        if (meeting.presenter_id === member.id) this.clearShare(id);
      }
      return { ok: true };
    });
  }

  private authorizeRealMedia() {
    if (this.config.mode === 'volcengine' && !this.config.allowUnverifiedHardStop) {
      throw new ApiError(503, 'RTC_HARD_STOP_UNVERIFIED', '正式 RTC 尚未通过强制停会验收，真实媒体授权已关闭。');
    }
  }

  token(id: string, identity: Identity): RtcGrant {
    return this.store.transaction(() => {
      const meeting = this.row(id);
      this.requireLive(meeting);
      const member = this.activeMember(id, identity);
      const app = this.admin.app(meeting.app_id);
      if (!app?.enabled || app.mode !== this.config.mode) throw new ApiError(409, 'NO_RTC_APP', '会议绑定的 RTC 应用已停用或不匹配当前模式。');
      this.authorizeRealMedia();
      const now = nowMs();
      this.checkCapacity(meeting, member.id, now);
      const expiresAt = Math.floor(Math.min(meeting.ends_at ?? now, now + 5 * 60000) / 1000) * 1000;
      if (expiresAt <= now + 1000) throw new ApiError(409, 'MEETING_ENDED', '会议即将结束。');
      this.billing.assertAuthorized({ meetingId: id, memberId: member.id, now, expiresAt });
      const version = this.admin.version(meeting.app_version_id);
      const mock = app.mode === 'mock';
      let token = 'mock';
      if (!mock) {
        if (!version.encrypted_key) throw new ApiError(503, 'RTC_UNAVAILABLE', '此 RTC 应用缺少签发密钥。');
        token = signRtcToken({ appId: version.provider_app_id, appKey: this.store.decrypt(version.encrypted_key, 'key:' + version.id),
          roomId: id, userId: member.id, issuedAt: now, expiresAt });
      }
      this.billing.recordGrant({ meetingId: id, memberId: member.id, issuedAt: now, expiresAt });
      this.store.run('UPDATE participants SET seen_at = ? WHERE id = ?', now, member.id);
      return { appId: version.provider_app_id, roomId: id, userId: member.id, token, expiresAt, mock };
    });
  }

  memberAction(id: string, identity: Identity, action: string, body: unknown) {
    return this.store.transaction(() => {
      const meeting = this.row(id);
      this.requireLive(meeting);
      const member = this.activeMember(id, identity);
      if (member.seen_at <= nowMs() - onlineWindow) this.checkCapacity(meeting, member.id, nowMs());
      const data = object(body, true);
      switch (action) {
        case 'chat': {
          const text = word(data.text, '消息', 1, 1000, false).trim();
          if (!text) throw new ApiError(400, 'EMPTY_MESSAGE', '消息不能为空。');
          const now = nowMs();
          this.store.run('INSERT INTO messages(meeting_id, member_id, nickname, text, sent_at) VALUES (?,?,?,?,?)',
            id, member.id, member.nickname, text, now);
          this.store.run(`DELETE FROM messages WHERE meeting_id = ? AND id < COALESCE((
            SELECT id FROM messages WHERE meeting_id = ? ORDER BY id DESC LIMIT 1 OFFSET 999), 0)`, id, id);
          break;
        }
        case 'hand': {
          const raised = data.raised === undefined ? !member.hand_raised : checkbox(data.raised, '举手状态');
          this.store.run('UPDATE participants SET hand_raised = ? WHERE id = ?', Number(raised), member.id);
          break;
        }
        case 'share/request':
          if (!meeting.allow_share_requests) throw new ApiError(403, 'SHARE_REQUEST_DISABLED', '主持人未开放共享申请。');
          this.store.run('UPDATE participants SET share_requested = 1 WHERE id = ?', member.id);
          break;
        case 'share/start':
          if (meeting.presenter_id && meeting.presenter_id !== member.id) throw new ApiError(409, 'SHARE_BUSY', '已有报告人持有共享权限。');
          if (!meeting.presenter_id && !this.canManage(meeting, identity)) throw new ApiError(403, 'SHARE_REQUIRED', '需要主持人授权共享。');
          this.store.run('UPDATE meetings SET presenter_id = ?, sharing = 1 WHERE id = ?', member.id, id);
          break;
        case 'share/release':
          if (meeting.presenter_id === member.id) this.clearShare(id);
          break;
      }
      this.store.run('UPDATE participants SET seen_at = ? WHERE id = ?', nowMs(), member.id);
      return this.snapshot(id, identity);
    });
  }

  private clearShare(id: string) {
    this.store.run('UPDATE meetings SET presenter_id = NULL, sharing = 0 WHERE id = ?', id);
  }

  manage(id: string, identity: Identity, body: unknown) {
    return this.store.transaction(() => {
      const meeting = this.row(id);
      this.requireLive(meeting);
      this.requireManage(meeting, identity);
      const data = object(body);
      const action = data.action;
      const actionsWithTarget = ['mute', 'remove', 'transfer', 'grant-share', 'admit', 'deny'];
      const targetId = actionsWithTarget.includes(String(action)) ? identifier(data.memberId, '参会人 ID') : null;
      const target = targetId && this.store.get<MemberRow>('SELECT * FROM participants WHERE meeting_id = ? AND id = ?', id, targetId);
      if (targetId && !target) throw new ApiError(404, 'MEMBER_NOT_FOUND', '参会人不存在。');
      const active = () => {
        if (!target || target.status !== 'active') throw new ApiError(409, 'MEMBER_NOT_ACTIVE', '参会人当前未入会。');
        return target;
      };
      switch (action) {
        case 'mute':
          this.store.run('UPDATE participants SET mute_revision = mute_revision + 1 WHERE id = ?', active().id);
          break;
        case 'mute-all':
          this.store.run("UPDATE participants SET mute_revision = mute_revision + 1 WHERE meeting_id = ? AND status = 'active'", id);
          break;
        case 'remove': {
          const member = active();
          if (member.id === meeting.host_member_id) throw new ApiError(409, 'TRANSFER_HOST_FIRST', '请先转移主持人。');
          this.store.run("UPDATE participants SET status = 'removed', hand_raised = 0, share_requested = 0 WHERE id = ?", member.id);
          if (meeting.presenter_id === member.id) this.clearShare(id);
          if (!this.management.queueStop(meeting.app_version_id, id, member.id) && this.config.mode === 'volcengine') {
            this.store.audit(this.actor(identity, this.member(id, identity)), 'rtc_stop_not_configured', member.id);
          }
          break;
        }
        case 'lock':
        case 'unlock':
          this.store.run('UPDATE meetings SET locked = ? WHERE id = ?', Number(action === 'lock'), id);
          break;
        case 'transfer':
          this.store.run('UPDATE meetings SET host_member_id = ? WHERE id = ?', active().id, id);
          break;
        case 'grant-share': {
          const member = active();
          if (meeting.presenter_id && meeting.presenter_id !== member.id) throw new ApiError(409, 'SHARE_BUSY', '请先撤销当前报告人的共享权限。');
          this.store.run('UPDATE meetings SET presenter_id = ? WHERE id = ?', member.id, id);
          this.store.run('UPDATE participants SET share_requested = 0 WHERE id = ?', member.id);
          break;
        }
        case 'revoke-share':
          this.clearShare(id);
          break;
        case 'admit':
        case 'deny': {
          if (!target || target.status !== 'waiting') throw new ApiError(409, 'MEMBER_NOT_WAITING', '此参会人不在等候室。');
          if (action === 'admit') this.checkCapacity(meeting, target.id, nowMs());
          this.store.run('UPDATE participants SET status = ?, seen_at = ? WHERE id = ?',
            action === 'admit' ? 'active' : 'denied', nowMs(), target.id);
          break;
        }
        default:
          throw new ApiError(400, 'INVALID_ACTION', '不支持该主持人操作。');
      }
      this.store.audit(this.actor(identity, this.member(id, identity)), 'meeting.' + action, targetId ?? id);
      return this.member(id, identity) ? { snapshot: this.snapshot(id, identity) } : { meeting: this.publicMeeting(id) };
    });
  }

  finishLiveRtcMeetings(now: number) {
    this.store.transaction(() => {
      const active = this.store.all<MeetingRow>(`SELECT m.* FROM meetings m JOIN rtc_apps a
        ON a.id = m.app_id WHERE m.state = 'live' AND a.mode = 'volcengine'`);
      for (const meeting of active) this.endRow(meeting, Math.min(now, meeting.ends_at ?? now), 'launcher');
    });
  }

  sweep(now: number) {
    return this.store.transaction(() => {
      const changed = new Set<string>();
      const reasons = new Map<string, 'budget' | 'disabled' | 'rtc_gate' | undefined>();
      for (const meeting of this.store.all<MeetingRow>("SELECT * FROM meetings WHERE state = 'live'")) {
        const pending = this.store.get<{deadline:number}>('SELECT deadline FROM launcher_pending WHERE room_id=?', meeting.id);
        const deadline = Math.min(meeting.ends_at ?? now, pending?.deadline ?? Infinity);
        if (deadline <= now) {
          this.endRow(meeting, deadline, 'system');
          changed.add(meeting.id);
        } else {
          const instant = this.billing.isInstant(meeting.id);
          const key = meeting.app_id + (instant ? '/instant' : '/standard');
          if (!reasons.has(key)) {
            const app = this.admin.app(meeting.app_id);
            const usage = instant ? null : this.billing.summary(meeting.app_id, now);
            const reason = !app?.enabled || app.mode !== this.config.mode ? 'disabled'
              : app.mode === 'volcengine' && !this.config.allowUnverifiedHardStop ? 'rtc_gate'
              : usage && usage.committedMinutes > usage.limitMinutes ? 'budget' : undefined;
            reasons.set(key, reason);
          }
          const reason = reasons.get(key);
          if (reason) {
            this.store.audit('system', 'meeting.stop.' + reason, meeting.id, now);
            this.endRow(meeting, now, 'system');
            changed.add(meeting.id);
          }
        }
      }
      for (const { id } of this.store.all<{ id: string }>(`SELECT m.id FROM meetings m JOIN participants p ON m.presenter_id = p.id
        WHERE m.state = 'live' AND p.seen_at <= ?`, now - onlineWindow)) {
        this.clearShare(id);
        changed.add(id);
      }
      this.store.run('DELETE FROM sessions WHERE expires_at <= ?', now);
      return changed;
    });
  }
}
