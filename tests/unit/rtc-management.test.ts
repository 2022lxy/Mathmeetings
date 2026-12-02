import { describe, expect, it, vi } from 'vitest';
import {
  reconcilableUsageWindow, signManagementRequest, VolcRtcManagement,
} from '../../packages/rtc-provider/management.ts';

const synthetic = { accessKeyId: 'fake-ak', secretAccessKey: 'fake-sk', sessionToken: 'test-temp-session' };
const time = new Date('2026-12-02T12:10:03Z');

function reply(result: unknown) {
  return Response.json({ ResponseMetadata: { RequestId: 'test-req' }, Result: result });
}

describe('Volcengine management requests', () => {
  it('matches synthetic vectors from the official Node Signer 1.36.2', () => {
    const ban = signManagementRequest(synthetic, 'BanRoomUser',
      { AppId: 'sample', RoomId: 'room-test', ForbiddenInterval: 600 }, time);
    expect(ban.headers.authorization).toBe(
      'HMAC-SHA256 Credential=fake-ak/20261202/cn-north-1/rtc/request, SignedHeaders=host;x-content-sha256;x-date;x-security-token, Signature=9e1c3cb964736e001078d904b3936faf5706c512a948dfadfad2e2c486be5863',
    );
    const usage = signManagementRequest(synthetic, 'ListUsages',
      { AppId: 'sample', StartTime: '2026-11-27T16:00:00Z', EndTime: '2026-12-01T16:00:00Z' }, time);
    expect(usage.headers.authorization).toBe(
      'HMAC-SHA256 Credential=fake-ak/20261202/cn-north-1/rtc/request, SignedHeaders=host;x-content-sha256;x-date;x-security-token, Signature=9a089967a686df2a9ad92ca5b2fb8ad0db4101919d4337b81dc6a3ed56bdcaeb',
    );
  });

  it('sends a positive room-specific ban period and validates provider acknowledgment', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ Message: 'success' }))
      .mockResolvedValueOnce(Response.json({ ResponseMetadata: { RequestId: 'test-req', Error: { Message: 'do not report' } } }));
    const client = new VolcRtcManagement(synthetic, { fetch: request, now: () => time });
    await expect(client.banRoom({ appId: 'app', roomId: 'room', userId: 'user', forbiddenIntervalSeconds: 0 })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    const stop = { appId: 'app', roomId: 'room', userId: 'user', forbiddenIntervalSeconds: 600 };
    await expect(client.banRoom(stop)).resolves.toEqual({ requestId: 'test-req' });
    expect(request).toHaveBeenCalledWith(
      'https://rtc.volcengineapi.com/?Action=BanRoomUser&Version=2023-11-01',
      expect.objectContaining({ method: 'POST', redirect: 'error', body: '{"AppId":"app","RoomId":"room","UserId":"user","ForbiddenInterval":600}' }),
    );
    await expect(client.banRoom(stop)).rejects.toMatchObject({ kind: 'upstream', requestId: 'test-req' });
  });

  it('aggregates the daily resolution buckets and excludes an inclusive end date', async () => {
    const usage = {
      TimeStamp: '2026-12-01T00:00:00+08:00',
      Audio: 1, VideoSDM: 2, VideoSD: 3, VideoHD: 4, Video2K: 5, Video4K: 6,
    };
    const request = vi.fn<typeof fetch>().mockResolvedValue(reply({
      Usages: [usage, { ...usage, TimeStamp: '2026-12-02T00:00:00+08:00' }],
    }));
    const client = new VolcRtcManagement(synthetic, { fetch: request, now: () => time });
    const window = reconcilableUsageWindow(time.getTime());
    expect(window.endTime).toBe(Date.parse('2026-12-02T00:00:00+08:00'));
    const result = await client.listUsages({ appId: 'app', ...window });
    expect(result.days).toEqual([{
      startsAt: Date.parse(usage.TimeStamp), audio: 1, video360p: 2, video720p: 3, video1080p: 4,
      video2k: 5, video4k: 6, totalMinutes: 21,
    }]);
    const beforePublication = reconcilableUsageWindow(Date.parse('2026-12-02T07:59:00+08:00'));
    expect(beforePublication.endTime).toBe(Date.parse('2026-12-01T00:00:00+08:00'));
  });
});
