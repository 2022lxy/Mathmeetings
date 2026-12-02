import type { IRTCEngine, ScreenEncoderConfig } from '@volcengine/rtc';
import type { RtcGrant } from '../shared/src/index';

export const screenPresets = [
  { id: 'bandwidth', label: '节省带宽', width: 1280, height: 720, frameRate: 10, maxBitrateKbps: 1500, experimental: false },
  { id: 'hd', label: '标准高清', width: 1920, height: 1080, frameRate: 15, maxBitrateKbps: 3000, experimental: false },
  { id: 'document', label: '静态文档', width: 1920, height: 1080, frameRate: 5, maxBitrateKbps: 2000, experimental: false },
  { id: 'qhd', label: '2K 高清', width: 2560, height: 1440, frameRate: 15, maxBitrateKbps: 6000, experimental: true },
  { id: 'uhd', label: '4K 文档', width: 3840, height: 2160, frameRate: 10, maxBitrateKbps: 10000, experimental: true },
  { id: 'motion', label: '动态内容', width: 1920, height: 1080, frameRate: 30, maxBitrateKbps: 4000, experimental: false },
] as const;

export type ScreenPresetId = (typeof screenPresets)[number]['id'];

export interface RtcQuality {
  rttMs?: number;
  packetLossPercent?: number;
  bitrateKbps?: number;
  framesPerSecond?: number;
  captureWidth?: number;
  captureHeight?: number;
  receivedWidth?: number;
  receivedHeight?: number;
  uplink?: number;
  downlink?: number;
}

export interface RtcDevice {
  id: string;
  label: string;
}

interface RtcCallbacks {
  onShareEnded?: () => void;
  onQuality?: (quality: RtcQuality) => void;
  onSpeaker?: (userId: string | null) => void;
  onConnection?: (state: string) => void;
  onAutoplayBlocked?: () => void;
}

export interface RtcClient {
  updateToken(token: string): Promise<void>;
  setMicrophone(enabled: boolean, deviceId?: string): Promise<void>;
  listDevices(): Promise<{ microphones: RtcDevice[]; speakers: RtcDevice[] }>;
  setSpeaker(deviceId: string): Promise<void>;
  resumeAudio(): Promise<void>;
  startShare(presetId: ScreenPresetId): Promise<void>;
  stopShare(): Promise<void>;
  setScreenView(ownerId: string | null, element: HTMLElement | null): Promise<void>;
  leave(): Promise<void>;
}

type VolcSdk = typeof import('@volcengine/rtc');
type ScreenPreset = (typeof screenPresets)[number];

interface LocalShare {
  cancelled: boolean;
  published: boolean;
  sourceSet: boolean;
  config: ScreenEncoderConfig;
  track?: MediaStreamTrack;
  setup?: Promise<void>;
  cleanup?: Promise<void>;
  adaptation?: Promise<void>;
  reductions: number;
}

function encoderConfig(preset: ScreenPreset): ScreenEncoderConfig {
  return {
    width: preset.width,
    height: preset.height,
    frameRate: preset.frameRate,
    maxKbps: preset.maxBitrateKbps,
    contentHint: preset.id === 'motion' ? 'motion' : 'detail',
  };
}

function devices(items: MediaDeviceInfo[], label: string): RtcDevice[] {
  return items.filter((item) => item.deviceId).map((item, index) => ({
    id: item.deviceId,
    label: item.label || `${label} ${index + 1}`,
  }));
}

class VolcRtcClient implements RtcClient {
  private readonly engine: IRTCEngine;
  private closed = false;
  private microphoneOn = false;
  private microphoneDevice?: string;
  private microphoneWork = Promise.resolve();
  private share: LocalShare | null = null;
  private readonly availableScreens = new Set<string>();
  private desiredScreenOwner: string | null = null;
  private subscribedScreenOwner: string | null = null;
  private player: { owner: string; element: HTMLElement } | null = null;
  private screenElement: HTMLElement | null = null;
  private screenWork = Promise.resolve();
  private quality: RtcQuality = {};
  private speakerTimeout?: ReturnType<typeof setTimeout>;
  private weakReports = 0;

  constructor(
    private readonly sdk: VolcSdk,
    private readonly grant: RtcGrant,
    private readonly callbacks: RtcCallbacks,
  ) {
    this.sdk.default.setLogConfig({ logLevel: 'none' });
    this.engine = this.sdk.default.createEngine(grant.appId);
    const { events, ErrorCode } = this.sdk.default;
    const { ConnectionState, MediaType } = this.sdk;
    const states: Record<number, string> = {
      [ConnectionState.CONNECTION_START]: 'connecting',
      [ConnectionState.CONNECTION_STATE_DISCONNECTED]: 'disconnected',
      [ConnectionState.CONNECTION_STATE_CONNECTING]: 'connecting',
      [ConnectionState.CONNECTION_STATE_CONNECTED]: 'connected',
      [ConnectionState.CONNECTION_STATE_RECONNECTING]: 'reconnecting',
      [ConnectionState.CONNECTION_STATE_RECONNECTED]: 'connected',
      [ConnectionState.CONNECTION_STATE_LOST]: 'reconnecting',
    };

    this.engine.on(events.onConnectionStateChanged, ({ state }) => {
      if (this.closed) return;
      this.callbacks.onConnection?.(states[state] ?? 'disconnected');
      if (states[state] === 'connected') this.refreshScreenSubscription();
    });
    this.engine.on(events.onError, (event) => {
      if (this.closed) return;
      if (event.errorCode === ErrorCode.TOKEN_EXPIRED) this.callbacks.onConnection?.('token-expired');
    });
    this.engine.on(events.onAutoplayFailed, () => this.callbacks.onAutoplayBlocked?.());
    this.engine.on(events.onActiveSpeaker, ({ userId }) => {
      clearTimeout(this.speakerTimeout);
      this.callbacks.onSpeaker?.(userId);
      this.speakerTimeout = setTimeout(() => this.callbacks.onSpeaker?.(null), 1300);
    });

    this.engine.on(events.onUserPublishScreen, ({ userId, mediaType }) => {
      if ((mediaType & MediaType.VIDEO) === 0) return;
      this.availableScreens.add(userId);
      this.refreshScreenSubscription();
    });
    this.engine.on(events.onUserUnpublishScreen, ({ userId, mediaType }) => {
      if ((mediaType & MediaType.VIDEO) !== 0) this.removeRemoteScreen(userId);
    });
    this.engine.on(events.onUserLeave, ({ userInfo }) => this.removeRemoteScreen(userInfo.userId));

    this.engine.on(events.onNetworkQuality, (uplink, downlink) => {
      this.reportQuality({ uplink, downlink });
      this.considerReducingQuality(uplink);
    });
    this.engine.on(events.onLocalStreamStats, ({ isScreen, videoStats, audioStats }) => {
      if (isScreen && this.share?.track && !this.share.cancelled && videoStats) {
        const settings = this.share.track.getSettings();
        this.reportQuality({
          captureWidth: settings.width,
          captureHeight: settings.height,
          bitrateKbps: videoStats.sentKBitrate,
          framesPerSecond: videoStats.sentFrameRate,
          rttMs: videoStats.rtt,
          packetLossPercent: videoStats.videoLossRate * 100,
        });
      } else if (audioStats && !this.desiredScreenOwner) {
        this.reportQuality({ rttMs: audioStats.rtt, packetLossPercent: audioStats.audioLossRate * 100 });
      }
    });
    this.engine.on(events.onRemoteStreamStats, ({ userId, isScreen, videoStats, audioStats }) => {
      if (isScreen && userId === this.desiredScreenOwner && userId === this.subscribedScreenOwner && videoStats) {
        this.reportQuality({
          receivedWidth: videoStats.width || undefined,
          receivedHeight: videoStats.height || undefined,
          bitrateKbps: videoStats.receivedKBitrate,
          framesPerSecond: videoStats.decoderOutputFrameRate,
          rttMs: videoStats.rtt,
          packetLossPercent: videoStats.videoLossRate * 100,
        });
      } else if (audioStats && !this.desiredScreenOwner) {
        this.reportQuality({ rttMs: audioStats.rtt, packetLossPercent: audioStats.audioLossRate * 100 });
      }
    });
  }

  async join() {
    await this.engine.joinRoom(this.grant.token, this.grant.roomId, { userId: this.grant.userId }, {
      isAutoPublish: false,
      isAutoSubscribeAudio: true,
      isAutoSubscribeVideo: false,
    });
    this.engine.enableAudioPropertiesReport({ interval: 500 });
  }

  async updateToken(token: string) {
    await this.engine.updateToken(token);
  }

  setMicrophone(enabled: boolean, deviceId?: string) {
    const next = this.microphoneWork.then(async () => {
      if (this.closed) return;
      const { MediaType, StreamIndex } = this.sdk;
      if (!enabled) {
        if (!this.microphoneOn) return;
        this.microphoneOn = false;
        await this.engine.stopAudioCapture().finally(() => this.engine.unpublishStream(MediaType.AUDIO));
        return;
      }
      if (this.microphoneOn) {
        if (deviceId && this.microphoneDevice !== deviceId) {
          await this.engine.setAudioCaptureDevice(deviceId);
          this.microphoneDevice = deviceId;
        }
        return;
      }
      await this.engine.startAudioCapture(deviceId);
      if (this.closed) {
        this.engine.getLocalStreamTrack(StreamIndex.STREAM_INDEX_MAIN, 'audio')?.stop();
        return;
      }
      try {
        await this.engine.publishStream(MediaType.AUDIO);
        this.microphoneOn = true;
        this.microphoneDevice = deviceId;
      } catch (error) {
        await this.engine.stopAudioCapture().catch(() => undefined);
        throw error;
      }
    });
    this.microphoneWork = next.catch(() => undefined);
    return next;
  }

  async listDevices() {
    const items = await this.sdk.default.enumerateDevices();
    return {
      microphones: devices(items.filter((item) => item.kind === 'audioinput'), '麦克风'),
      speakers: devices(items.filter((item) => item.kind === 'audiooutput'), '扬声器'),
    };
  }

  async setSpeaker(deviceId: string) {
    await this.engine.setAudioPlaybackDevice(deviceId);
  }

  async resumeAudio() {
    const { MediaType, StreamIndex } = this.sdk;
    const promises = [this.engine.play(undefined, MediaType.AUDIO, StreamIndex.STREAM_INDEX_MAIN)];
    if (this.player) promises.push(this.engine.play(this.player.owner, MediaType.VIDEO, StreamIndex.STREAM_INDEX_SCREEN));
    await Promise.all(promises);
  }

  async startShare(presetId: ScreenPresetId) {
    if (this.closed || this.desiredScreenOwner !== this.grant.userId) throw new Error('尚未取得屏幕共享权限');
    if (this.share) throw new Error('已有屏幕共享正在处理');
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('当前浏览器无法共享屏幕，请使用 HTTPS 下的桌面 Chrome 或 Edge');
    const preset = screenPresets.find(({ id }) => id === presetId);
    if (!preset) throw new Error('屏幕共享画质档位无效');

    const share: LocalShare = {
      cancelled: false,
      published: false,
      sourceSet: false,
      config: encoderConfig(preset),
      reductions: 0,
    };
    this.share = share;
    this.weakReports = 0;
    const { MediaType, StreamIndex, VideoSourceType } = this.sdk;
    const screen = StreamIndex.STREAM_INDEX_SCREEN;

    // Open the browser picker within the user gesture. Apply the SDK encoder preset before publishing.
    share.setup = (async () => {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: { width: { ideal: preset.width }, height: { ideal: preset.height }, frameRate: { ideal: preset.frameRate } },
      });
      const track = stream.getVideoTracks()[0];
      if (!track || share.cancelled || this.closed) {
        stream.getTracks().forEach((item) => item.stop());
        throw new Error('屏幕共享已取消');
      }
      share.track = track;
      if ('contentHint' in track && share.config.contentHint) track.contentHint = share.config.contentHint;
      track.addEventListener('ended', () => {
        if (share.cancelled || this.closed) return;
        this.callbacks.onShareEnded?.();
        void this.stopShare().catch(() => undefined);
      }, { once: true });
      await this.engine.setScreenEncoderConfig(share.config);
      if (share.cancelled) return;
      await this.engine.setVideoSourceType(screen, VideoSourceType.VIDEO_SOURCE_TYPE_EXTERNAL);
      share.sourceSet = true;
      if (share.cancelled || track.readyState === 'ended') return;
      await this.engine.setExternalVideoTrack(screen, track);
      if (share.cancelled || track.readyState !== 'live') return;
      await this.engine.publishScreen(MediaType.VIDEO);
      share.published = true;
      if (share.cancelled) return;
      const { width, height } = track.getSettings();
      this.reportQuality({ captureWidth: width, captureHeight: height });
      this.reconcilePlayer();
    })();
    try {
      await share.setup;
      if (share.cancelled || !share.published) throw new Error('屏幕共享已取消');
    } catch (error) {
      await this.closeShare(share);
      throw error;
    }
  }

  async stopShare() {
    const share = this.share;
    if (!share) return;
    share.cancelled = true;
    // The browser picker cannot be dismissed by JavaScript. Any late track is closed on arrival.
    if (share.track) await this.closeShare(share);
  }

  private closeShare(share: LocalShare) {
    if (share.cleanup) return share.cleanup;
    share.cancelled = true;
    share.track?.stop();
    share.cleanup = (async () => {
      try {
        await share.setup?.catch(() => undefined);
        await share.adaptation?.catch(() => undefined);
        if (share.published) await this.engine.unpublishScreen(this.sdk.MediaType.VIDEO).catch(() => undefined);
        if (share.sourceSet) await this.engine.stopScreenCapture().catch(() => undefined);
      } finally {
        if (this.share === share) this.share = null;
        this.clearScreenQuality();
        this.reconcilePlayer();
      }
    })();
    return share.cleanup;
  }

  async setScreenView(ownerId: string | null, element: HTMLElement | null) {
    if (this.closed) return;
    if (ownerId !== this.desiredScreenOwner) this.clearScreenQuality();
    this.desiredScreenOwner = ownerId;
    this.screenElement = element;
    this.reconcilePlayer();
    if (ownerId !== this.grant.userId) await this.stopShare();
    await this.queueScreenSubscription();
  }

  private removeRemoteScreen(userId: string) {
    this.availableScreens.delete(userId);
    if (this.player?.owner === userId) this.unbindPlayer();
    if (this.desiredScreenOwner === userId) this.clearScreenQuality();
    this.refreshScreenSubscription();
  }

  private refreshScreenSubscription() {
    void this.queueScreenSubscription().catch(() => undefined);
  }

  private queueScreenSubscription() {
    const next = this.screenWork.then(async () => {
      if (this.closed) return;
      const desired = this.desiredScreenOwner;
      const previous = this.subscribedScreenOwner;
      const authorizedRemote = desired && desired !== this.grant.userId && this.availableScreens.has(desired) ? desired : null;
      if (previous && previous !== authorizedRemote) {
        try {
          await this.engine.unsubscribeScreen(previous, this.sdk.MediaType.VIDEO);
        } catch (error) {
          if (this.availableScreens.has(previous)) throw error;
        }
        this.subscribedScreenOwner = null;
      }
      if (authorizedRemote && this.subscribedScreenOwner !== authorizedRemote && !this.closed
        && this.desiredScreenOwner === authorizedRemote && this.availableScreens.has(authorizedRemote)) {
        await this.engine.subscribeScreen(authorizedRemote, this.sdk.MediaType.VIDEO);
        this.subscribedScreenOwner = authorizedRemote;
      }
      this.reconcilePlayer();
    });
    this.screenWork = next.catch(() => undefined);
    return next;
  }

  private unbindPlayer() {
    const { player } = this;
    if (!player) return;
    this.player = null;
    const screen = this.sdk.StreamIndex.STREAM_INDEX_SCREEN;
    if (player.owner === this.grant.userId) this.engine.setLocalVideoPlayer(screen);
    else this.engine.setRemoteVideoPlayer(screen, { userId: player.owner });
  }

  private reconcilePlayer() {
    const { desiredScreenOwner: owner, screenElement: element } = this;
    const local = owner === this.grant.userId;
    const canDisplay = !this.closed && owner && element && (
      local ? this.share?.published && !this.share.cancelled
        : this.subscribedScreenOwner === owner && this.availableScreens.has(owner)
    );
    if (canDisplay && this.player?.owner === owner && this.player.element === element) return;
    this.unbindPlayer();
    if (!canDisplay || !owner || !element) return;
    const screen = this.sdk.StreamIndex.STREAM_INDEX_SCREEN;
    const config = { renderDom: element, renderMode: this.sdk.VideoRenderMode.RENDER_MODE_FIT, userId: owner };
    if (local) this.engine.setLocalVideoPlayer(screen, config);
    else this.engine.setRemoteVideoPlayer(screen, config);
    this.player = { owner, element };
  }

  private reportQuality(patch: RtcQuality) {
    if (this.closed) return;
    this.quality = { ...this.quality, ...patch };
    this.callbacks.onQuality?.(this.quality);
  }

  private clearScreenQuality() {
    const { uplink, downlink } = this.quality;
    this.quality = {};
    this.reportQuality({ uplink, downlink });
  }

  private considerReducingQuality(uplink: number) {
    const share = this.share;
    if (!share?.published || share.cancelled || share.adaptation || share.reductions >= 2) return;
    this.weakReports = uplink >= this.sdk.NetworkQuality.BAD ? this.weakReports + 1 : 0;
    if (this.weakReports < 3) return;
    this.weakReports = 0;
    const previous = share.config;
    const width = Number(previous.width);
    const height = Number(previous.height);
    const frameRate = Number(previous.frameRate);
    const config = share.reductions++ === 0 && frameRate > 5
      ? { ...previous, frameRate: Math.max(5, Math.round(frameRate / 2)) }
      : { ...previous, width: Math.min(width, 1280), height: Math.min(height, 720), maxKbps: Math.min(previous.maxKbps, 1500) };
    share.adaptation = this.engine.setScreenEncoderConfig(config)
      .then(() => { share.config = config; })
      .catch(() => undefined)
      .finally(() => { share.adaptation = undefined; });
  }

  async leave() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.speakerTimeout);
    this.engine.enableAudioPropertiesReport({ interval: 0 });
    this.unbindPlayer();
    this.engine.getLocalStreamTrack(this.sdk.StreamIndex.STREAM_INDEX_MAIN, 'audio')?.stop();
    try {
      await this.stopShare();
      await this.engine.leaveRoom();
    } finally {
      this.sdk.default.destroyEngine(this.engine);
    }
  }
}

class MockRtcClient implements RtcClient {
  private owner: string | null = null;

  constructor(private readonly userId: string) {}

  async updateToken() {}
  async setMicrophone() {}
  async listDevices() { return { microphones: [], speakers: [] }; }
  async setSpeaker() {}
  async resumeAudio() {}
  async startShare() {
    if (this.owner !== this.userId) throw new Error('尚未取得屏幕共享权限');
  }
  async stopShare() {}
  async setScreenView(ownerId: string | null) { this.owner = ownerId; }
  async leave() { this.owner = null; }
}

export async function createRtcClient(grant: RtcGrant, callbacks: RtcCallbacks = {}): Promise<RtcClient> {
  if (grant.mock) {
    callbacks.onConnection?.('connected');
    return new MockRtcClient(grant.userId);
  }
  const sdk = await import('@volcengine/rtc');
  if (!await sdk.default.isSupported()) throw new Error('当前浏览器不支持火山引擎实时音视频');
  const client = new VolcRtcClient(sdk, grant, callbacks);
  try {
    await client.join();
    return client;
  } catch (error) {
    await client.leave().catch(() => undefined);
    throw error;
  }
}
