import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRtcClient } from '../../packages/rtc-provider/client';

const { engine, events, handlers, createEngine } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  return {
    handlers,
    events: new Proxy({}, { get: (_target, event: string) => event }),
    createEngine: vi.fn(),
    engine: {
      on: (event: string, handler: (...args: unknown[]) => void) => handlers.set(event, handler),
      joinRoom: vi.fn(),
      enableAudioPropertiesReport: vi.fn(),
      subscribeScreen: vi.fn(),
      unsubscribeScreen: vi.fn(),
      setScreenEncoderConfig: vi.fn(),
      setVideoSourceType: vi.fn(),
      setExternalVideoTrack: vi.fn(),
      publishScreen: vi.fn(),
      unpublishScreen: vi.fn(),
      stopScreenCapture: vi.fn(),
      setRemoteVideoPlayer: vi.fn(),
      setLocalVideoPlayer: vi.fn(),
      getLocalStreamTrack: vi.fn(),
      leaveRoom: vi.fn(),
    },
  };
});

vi.mock('@volcengine/rtc', () => ({
  default: {
    events,
    ErrorCode: {},
    setLogConfig() {},
    createEngine,
    isSupported: () => true,
    destroyEngine() {},
  },
  ConnectionState: {},
  MediaType: { AUDIO: 1, VIDEO: 2 },
  StreamIndex: { STREAM_INDEX_MAIN: 0, STREAM_INDEX_SCREEN: 1 },
  VideoSourceType: { VIDEO_SOURCE_TYPE_EXTERNAL: 0 },
  VideoRenderMode: { RENDER_MODE_FIT: 1 },
}));

const grant = {
  mock: false,
  appId: 'test-app',
  roomId: 'test-room',
  userId: 'member-a',
  expiresAt: 1_800_000_000_000,
  token: 'test',
};

beforeEach(() => {
  handlers.clear();
  vi.clearAllMocks();
  createEngine.mockReturnValue(engine);
  engine.stopScreenCapture.mockResolvedValue(undefined);
  engine.unpublishScreen.mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllGlobals());

it('subscribes to the authorized screen only and unsubscribes on revocation', async () => {
  const client = await createRtcClient(grant);
  const element = {} as HTMLElement;
  handlers.get('onUserPublishScreen')?.({ userId: 'unauthorized', mediaType: 2 });
  handlers.get('onUserPublishScreen')?.({ userId: 'member-b', mediaType: 2 });
  await client.setScreenView('member-b', element);
  expect(engine.subscribeScreen.mock.calls).toEqual([['member-b', 2]]);
  expect(engine.setRemoteVideoPlayer).toHaveBeenCalledWith(1, { renderDom: element, renderMode: 1, userId: 'member-b' });
  await client.setScreenView(null, element);
  expect(engine.unsubscribeScreen.mock.calls).toEqual([['member-b', 2]]);
  expect(engine.setRemoteVideoPlayer).toHaveBeenLastCalledWith(1, { userId: 'member-b' });
  await client.leave();
});

it('stops a late capture when authorization is revoked while the screen picker is open', async () => {
  const track = { stop: vi.fn() };
  type DisplayStream = { getTracks(): typeof track[]; getVideoTracks(): typeof track[] };
  let resolve!: (stream: DisplayStream) => void;
  const promise = new Promise<DisplayStream>((finish) => { resolve = finish; });
  const getDisplayMedia = vi.fn(() => promise);
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });

  const client = await createRtcClient(grant);
  await client.setScreenView(grant.userId, null);
  const sharing = client.startShare('document');
  expect(getDisplayMedia).toHaveBeenCalledOnce();
  await client.setScreenView(null, null);
  resolve({ getTracks: () => [track], getVideoTracks: () => [track] });
  await expect(sharing).rejects.toThrow('屏幕共享已取消');
  expect(track.stop).toHaveBeenCalledOnce();
  expect(engine.publishScreen).not.toHaveBeenCalled();
  await client.leave();
});

it('stops the local track and unpublishes on floor revocation', async () => {
  const track = Object.assign(new EventTarget(), {
    readyState: 'live',
    contentHint: '',
    stop: vi.fn(),
    getSettings: () => ({ width: 1910, height: 1022 }),
  });
  const getDisplayMedia = vi.fn(async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }));
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
  const onQuality = vi.fn();
  const client = await createRtcClient(grant, { onQuality });
  await client.setScreenView(grant.userId, null);
  await client.startShare('document');
  expect(engine.setScreenEncoderConfig).toHaveBeenCalledWith({
    width: 1920, height: 1080, frameRate: 5, maxKbps: 2000, contentHint: 'detail',
  });
  expect(track.contentHint).toBe('detail');
  expect(onQuality).toHaveBeenLastCalledWith({ captureWidth: 1910, captureHeight: 1022, uplink: undefined, downlink: undefined });
  const revoke = client.setScreenView(null, null);
  expect(track.stop).toHaveBeenCalledOnce();
  await revoke;
  expect(engine.unpublishScreen).toHaveBeenCalledWith(2);
  await client.leave();
});

it('lets mock users exercise business floor control without creating an RTC engine', async () => {
  const client = await createRtcClient({ ...grant, mock: true });
  await expect(client.startShare('hd')).rejects.toThrow('尚未取得屏幕共享权限');
  await client.setScreenView(grant.userId, null);
  await client.startShare('hd');
  await client.leave();
  expect(createEngine).not.toHaveBeenCalled();
});
