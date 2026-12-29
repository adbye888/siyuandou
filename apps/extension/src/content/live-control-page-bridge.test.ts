import { describe, expect, it } from 'vitest';
import { parseLiveControlRoomStatsPayload } from './live-control-page-bridge.js';

describe('parseLiveControlRoomStatsPayload', () => {
  it('parses real live room_stats payload (room 7724525201890757402) with exactPayUsers and fen->yuan conversions', () => {
    const livePayload = {
      st: 0,
      code: 0,
      data: {
        pay_order_gmv: { '1798552620': 5360156 },
        online_user_cnt: { '1798552620': 1602 },
        watch_sold_rate: { '1798552620': 0.011860174781523096 },
        uv_value: { '1798552620': 3345.9151061173534 },
        fans_turn_rate: { '1798552620': 0.0149812734082397 },
        avg_watch_duration: 168.22,
        new_fans_ucnt: { '1798552620': 24 },
        current_user_cnt: 45,
      },
    };

    const parsed = parseLiveControlRoomStatsPayload(livePayload);
    expect(parsed).toEqual({
      ok: true,
      gmvYuan: 53601.56,
      userPayAmtYuan: 53601.56,
      onlineUsers: 45,
      watchUcnt: 1602,
      watchPayRatePct: 1.19,
      uvValueYuan: 33.46,
      newFansCount: 24,
      avgWatchDurationSec: 168,
      exactPayUsers: 19,
    });
  });

  it('picks the largest finite timestamp bucket and ignores NaN / invalid entries', () => {
    const parsed = parseLiveControlRoomStatsPayload({
      st: 0,
      data: {
        pay_order_gmv: {
          '1798552500': 120000,
          '1798552620': 450050,
          '1798552680': Number.NaN,
          invalid_ts: 99999999,
        },
        online_user_cnt: {
          '1798552500': 200,
          '1798552620': 500,
        },
        watch_sold_rate: {
          '1798552500': 0.01,
          '1798552620': 0.02, // 500 * 0.02 = 10 exact
        },
        uv_value: 900.1,
        new_fans_ucnt: { '1798552500': 3, '1798552620': 9 },
        avg_watch_duration: { '1798552500': 90, '1798552620': 134.6 },
        current_user_cnt: { '1798552500': 12, '1798552620': 28 },
      },
    });

    expect(parsed).toEqual({
      ok: true,
      gmvYuan: 4500.5,
      userPayAmtYuan: 4500.5,
      onlineUsers: 28,
      watchUcnt: 500,
      watchPayRatePct: 2,
      uvValueYuan: 9,
      newFansCount: 9,
      avgWatchDurationSec: 135,
      exactPayUsers: 10,
    });
  });

  it('omits exactPayUsers when watchUcnt * watch_sold_rate deviates from an integer by more than 0.02', () => {
    const parsed = parseLiveControlRoomStatsPayload({
      st: 0,
      data: {
        pay_order_gmv: { '1798552620': 100000 },
        online_user_cnt: { '1798552620': 100 },
        watch_sold_rate: { '1798552620': 0.0135 }, // 100 * 0.0135 = 1.35 -> diff 0.35 > 0.02
        current_user_cnt: 12,
      },
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.watchUcnt).toBe(100);
    expect(parsed.watchPayRatePct).toBe(1.35);
    expect(parsed.exactPayUsers).toBeUndefined();
  });

  it('returns { ok: false } on API errors, malformed inputs, or missing core metrics', () => {
    expect(parseLiveControlRoomStatsPayload(null)).toEqual({ ok: false });
    expect(parseLiveControlRoomStatsPayload('bad')).toEqual({ ok: false });
    expect(parseLiveControlRoomStatsPayload({ st: 11001, msg: 'login expired', data: {} })).toEqual({
      ok: false,
    });
    expect(parseLiveControlRoomStatsPayload({ st: 0, code: 403, data: { current_user_cnt: 10 } })).toEqual({
      ok: false,
    });
    expect(parseLiveControlRoomStatsPayload({ st: 0, data: null })).toEqual({ ok: false });
    expect(
      parseLiveControlRoomStatsPayload({
        st: 0,
        data: { avg_watch_duration: 120, new_fans_ucnt: { '1': 5 } },
      }),
    ).toEqual({ ok: false });
  });
});
