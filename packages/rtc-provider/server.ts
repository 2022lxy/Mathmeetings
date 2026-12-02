import { createHmac, randomBytes } from 'node:crypto';

interface RtcTokenOptions {
  appId: string;
  appKey: string;
  roomId: string;
  userId: string;
  /** Unix milliseconds. */
  issuedAt: number;
  /** Unix milliseconds. Truncated to seconds so the token never outlasts this deadline. */
  expiresAt: number;
}

function uint16(value: number) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}

function uint32(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function sized(bytes: Buffer) {
  return Buffer.concat([uint16(bytes.length), bytes]);
}

// Token format 001 and privilege order from Volcengine's official Token SDK.
// https://docs.volcengine.com/docs/real-time-communication/token-authentication
export function signRtcToken({ appId, appKey, roomId, userId, issuedAt, expiresAt }: RtcTokenOptions) {
  if (!/^[a-zA-Z0-9]{24}$/.test(appId) || !appKey) {
    throw new Error('RTC 应用凭证格式无效');
  }
  if (!/^[a-zA-Z0-9_@.-]{1,128}$/.test(roomId) || !/^[a-zA-Z0-9_@-]{1,128}$/.test(userId)) {
    throw new Error('RTC 房间或成员 ID 格式无效');
  }

  const issuedSeconds = Math.floor(issuedAt / 1000);
  const expiresSeconds = Math.floor(expiresAt / 1000);
  if (!Number.isSafeInteger(issuedSeconds) || !Number.isSafeInteger(expiresSeconds)
    || issuedSeconds <= 0 || expiresSeconds <= issuedSeconds || expiresSeconds > 0xffffffff) {
    throw new Error('RTC Token 有效期无效');
  }

  // Volcengine expands the documented publish permission to audio, video and data.
  // Report presenter restrictions remain in the meeting service and receiving client.
  const privileges = [0, 1, 2, 3, 4];
  const expiry = uint32(expiresSeconds);
  const payload = Buffer.concat([
    randomBytes(4),
    uint32(issuedSeconds),
    expiry,
    sized(Buffer.from(roomId)),
    sized(Buffer.from(userId)),
    uint16(privileges.length),
    ...privileges.flatMap((privilege) => [uint16(privilege), expiry]),
  ]);
  const signature = createHmac('sha256', appKey).update(payload).digest();
  return '001' + appId + Buffer.concat([sized(payload), sized(signature)]).toString('base64');
}
