import type { AutoAiQueueStatus, CommentItem } from '@douyin-assistant/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutoAiDraftQueue,
  computeAutoAiPriority,
  type AutoAiQueuedWorkItem,
} from './auto-ai-queue.js';

function makeComment(
  id: string,
  text: string,
  overrides: Partial<CommentItem> = {},
): CommentItem {
  return {
    id,
    author: `买家_${id}`,
    text,
    timestamp: Date.now(),
    roomId: 'room_1',
    roomTitle: '测试直播间',
    isAnchor: false,
    isSystem: false,
    isQuestion: true,
    topics: [],
    ...overrides,
  };
}

describe('AutoAiDraftQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_797_500_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('queues burst comments without dropping any and paces execution at spacingMs', async () => {
    const t0 = Date.now();
    const executed: Array<{ id: string; elapsed: number }> = [];
    const statuses: AutoAiQueueStatus[] = [];

    const queue = new AutoAiDraftQueue<AutoAiQueuedWorkItem>({
      getSpacingMs: () => 2500,
      minYieldMs: 100,
      processor: async (item) => {
        executed.push({ id: item.comment.id, elapsed: Date.now() - t0 });
      },
      onStatusChange: (s) => statuses.push(s),
    });

    expect(queue.enqueue({ comment: makeComment('c1', '1号尺寸多大'), priority: 15 })).toBe(true);
    expect(queue.enqueue({ comment: makeComment('c2', '2号从哪里发货'), priority: 15 })).toBe(true);
    expect(queue.enqueue({ comment: makeComment('c3', '有现货吗'), priority: 15 })).toBe(true);
    // Duplicate id in queue is ignored
    expect(queue.enqueue({ comment: makeComment('c2', '重复'), priority: 15 })).toBe(false);

    await vi.advanceTimersByTimeAsync(0);
    expect(executed).toEqual([{ id: 'c1', elapsed: 0 }]);

    await vi.advanceTimersByTimeAsync(2499);
    expect(executed).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(executed).toEqual([
      { id: 'c1', elapsed: 0 },
      { id: 'c2', elapsed: 2500 },
    ]);

    await vi.advanceTimersByTimeAsync(2500);
    expect(executed).toEqual([
      { id: 'c1', elapsed: 0 },
      { id: 'c2', elapsed: 2500 },
      { id: 'c3', elapsed: 5000 },
    ]);

    expect(statuses.some((s) => s.processingCommentId === 'c1' && s.pendingCount === 2)).toBe(true);
    const last = statuses[statuses.length - 1];
    expect(last.processingCommentId).toBeNull();
    expect(last.pendingCount).toBe(0);
  });

  it('orders queued items by buyer-tag & question priority and falls back to FIFO on ties', async () => {
    const order: string[] = [];
    const queue = new AutoAiDraftQueue<AutoAiQueuedWorkItem>({
      getSpacingMs: () => 1500,
      processor: async (item) => {
        order.push(item.comment.id);
      },
    });

    const normal = makeComment('normal', '包邮吗');
    const regularSecond = makeComment('regular_2', '尺寸多少');
    const cartBuyer = makeComment('cart', '颜色有白色吗', { userTags: ['已加购'] });
    const pendingPay = makeComment('pending_pay', '马上付款从哪发', { userTags: ['待支付'] });

    queue.enqueue({
      comment: normal,
      priority: computeAutoAiPriority(normal, false),
    });
    queue.enqueue({
      comment: regularSecond,
      priority: computeAutoAiPriority(regularSecond, false),
    });
    queue.enqueue({
      comment: cartBuyer,
      priority: computeAutoAiPriority(cartBuyer, false),
    });
    queue.enqueue({
      comment: pendingPay,
      priority: computeAutoAiPriority(pendingPay, false),
    });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(order).toEqual(['pending_pay', 'cart', 'normal', 'regular_2']);
  });

  it('cancels pending queued items on manual draft and skips them cleanly', async () => {
    const executed: string[] = [];
    const queue = new AutoAiDraftQueue<AutoAiQueuedWorkItem>({
      getSpacingMs: () => 1500,
      processor: async (item) => {
        executed.push(item.comment.id);
      },
    });

    queue.enqueue({ comment: makeComment('c1', '问题1'), priority: 20 });
    queue.enqueue({ comment: makeComment('c2', '问题2'), priority: 20 });
    queue.enqueue({ comment: makeComment('c3', '问题3'), priority: 20 });

    await vi.advanceTimersByTimeAsync(0);
    expect(executed).toEqual(['c1']);

    queue.cancel('c2');
    expect(queue.getStatus().queuedCommentIds).toEqual(['c3']);
    // Once cancelled/manually handled, auto queue will not re-enqueue the same id
    expect(queue.enqueue({ comment: makeComment('c2', '问题2'), priority: 20 })).toBe(false);

    await vi.advanceTimersByTimeAsync(3000);
    expect(executed).toEqual(['c1', 'c3']);
  });

  it('enforces maxQueueSize eviction, maxAgeMs expiration, and continues after processor failures', async () => {
    const executed: string[] = [];
    const queue = new AutoAiDraftQueue<AutoAiQueuedWorkItem>({
      getSpacingMs: () => 1000,
      maxQueueSize: 2,
      maxAgeMs: 6000,
      minYieldMs: 50,
      processor: async (item) => {
        if (item.comment.id === 'fail_1') {
          // Simulate slow failed API call taking 7 seconds (exceeds maxAgeMs for queued stale items)
          await new Promise((resolve) => setTimeout(resolve, 7000));
          throw new Error('simulated upstream timeout');
        }
        executed.push(item.comment.id);
      },
    });

    queue.enqueue({ comment: makeComment('fail_1', '超长请求'), priority: 100 });
    await vi.advanceTimersByTimeAsync(0); // fail_1 is now actively processing

    // Push 3 items when maxQueueSize = 2: low_old should be evicted by low_new / high_vip
    expect(queue.enqueue({ comment: makeComment('low_old', '普通旧'), priority: 10 })).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.enqueue({ comment: makeComment('low_new', '普通新'), priority: 10 })).toBe(true);
    expect(queue.enqueue({ comment: makeComment('high_vip', '待支付'), priority: 115 })).toBe(true);

    expect(queue.getStatus().queuedCommentIds).toEqual(['high_vip', 'low_new']);

    // Finish the 7s failed processor; high_vip & low_new were enqueued at ~0s so after >6s they expire
    await vi.advanceTimersByTimeAsync(7200);
    expect(queue.getStatus().processingCommentId).toBeNull();
    expect(queue.getStatus().pendingCount).toBe(0);
    expect(executed).toEqual([]);

    // Queue remains healthy and accepts fresh items after previous error
    expect(queue.enqueue({ comment: makeComment('fresh_ok', '恢复正常'), priority: 30 })).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(executed).toEqual(['fresh_ok']);
  });
});
