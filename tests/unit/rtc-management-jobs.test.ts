import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RtcManagement } from '../../apps/server/src/rtc-management.ts';
import { Store } from '../../apps/server/src/store.ts';
import type { VolcRtcManagement } from '../../packages/rtc-provider/management.ts';

const key = Buffer.alloc(32, 19);
const start = Date.parse('2026-12-03T09:00:00+08:00');

function seed(store: Store) {
  const credential = store.encrypt(JSON.stringify({ accessKeyId: 'synthetic-id', secretAccessKey: 'synthetic-secret' }),
    'management:version');
  store.run("INSERT INTO rtc_apps VALUES ('application','test','test',1,0,?,10000,7000,8000,0,'version','volcengine')", start);
  store.run("INSERT INTO rtc_app_versions VALUES ('version','application','sample','encrypted',?,?)", credential, start);
}

function sample(date: string, minutes: number) {
  return {
    startsAt: Date.parse(date + 'T00:00:00+08:00'), audio: minutes, video360p: 0, video720p: 0,
    video1080p: 0, video2k: 0, video4k: 0, totalMinutes: minutes,
  };
}

describe('RTC management jobs', () => {
  it('persists a stop retry across restart and records provider confirmation only after success', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'mathmeeting-rtc-stop-'));
    const path = join(scratch, 'test.sqlite');
    const first = new Store(path, key);
    let second: Store | undefined;
    const ban = vi.fn<VolcRtcManagement['banRoom']>()
      .mockRejectedValueOnce(new Error('temporary outage'))
      .mockResolvedValueOnce({ requestId: 'test' });
    const usage = vi.fn<VolcRtcManagement['listUsages']>().mockResolvedValue({ requestId: 'test', days: [] });
    let now = start;
    const client = () => ({ banRoom: ban, listUsages: usage });
    try {
      seed(first);
      const initial = new RtcManagement(first, client, () => now);
      first.transaction(() => initial.queueStop('version', 'room', 'member'));
      await initial.run();
      expect(first.get('SELECT attempts,completed_at FROM rtc_stop_jobs')).toMatchObject({ attempts: 1, completed_at: null });
      await initial.close();

      now += 5000;
      second = new Store(path, key);
      const restarted = new RtcManagement(second, client, () => now);
      await restarted.run();
      expect(ban).toHaveBeenCalledTimes(2);
      expect(ban).toHaveBeenLastCalledWith({ appId: 'sample', roomId: 'room', userId: 'member', forbiddenIntervalSeconds: 600 });
      expect(second.get('SELECT completed_at FROM rtc_stop_jobs')).toMatchObject({ completed_at: now });
      await restarted.close();
    } finally {
      second?.db.close();
      first.db.close();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('reports no confirmed month totals while day one is missing and retains settled daily samples across syncs', async () => {
    const store = new Store(':memory:', key);
    const usage = vi.fn<VolcRtcManagement['listUsages']>()
      .mockResolvedValueOnce({ requestId: null, days: [sample('2026-12-02', 17)] })
      .mockResolvedValueOnce({ requestId: null, days: [sample('2026-12-01', 7)] });
    let now = start;
    try {
      seed(store);
      const manager = new RtcManagement(store, () => ({ banRoom: vi.fn(), listUsages: usage }), () => now);
      expect(manager.confirmedUsage('application', '2026-12')).toBeNull();
      await manager.run();
      expect(manager.confirmedUsage('application', '2026-12')).toBeNull();

      now += 6 * 60 * 60_000;
      await manager.run();
      expect(manager.confirmedUsage('application', '2026-12')).toEqual({
        minutes: 24, through: Date.parse('2026-12-03T00:00:00+08:00'),
      });
      await manager.close();
    } finally {
      store.db.close();
    }
  });
});
