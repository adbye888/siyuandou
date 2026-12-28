import {
  canUserAutoSendAiReply,
  getBuyerTagMeta,
  type AssistantStateBundle,
  type AutoAiQueueStatus,
  type CloudUserPublic,
  type CommentItem,
  type PageMode,
} from '@douyin-assistant/shared';

export const AUTO_SEND_AI_REPLY_MAX_COMMENT_AGE_MS = 45_000;

export interface AutoAiQueuedWorkItem {
  comment: CommentItem;
  senderTabId?: number;
  priority?: number;
  isBackfill?: boolean;
}

export function sanitizeUnauthorizedAutoSend(
  state: AssistantStateBundle,
  user?: CloudUserPublic | null,
): { state: AssistantStateBundle; changed: boolean } {
  if (canUserAutoSendAiReply(user)) {
    return { state, changed: false };
  }
  const rootEnabled = Boolean(state.llmConfig?.autoSendAiReply);
  const anyStoreEnabled = (state.stores || []).some((s) =>
    Boolean(s.llmOverride?.autoSendAiReply),
  );
  if (!rootEnabled && !anyStoreEnabled) {
    return { state, changed: false };
  }
  return {
    changed: true,
    state: {
      ...state,
      llmConfig: {
        ...state.llmConfig,
        autoSendAiReply: false,
      },
      stores: (state.stores || []).map((s) =>
        s.llmOverride?.autoSendAiReply
          ? {
              ...s,
              llmOverride: {
                ...s.llmOverride,
                autoSendAiReply: false,
              },
            }
          : s,
      ),
    },
  };
}

export function shouldAutoSendAiReply(params: {
  autoSendAiReply?: boolean;
  user?: CloudUserPublic | null;
  pageMode?: PageMode;
  isBackfill?: boolean;
  commentTimestamp?: number;
  now?: number;
  maxAgeMs?: number;
}): boolean {
  if (!params.autoSendAiReply) return false;
  if (!canUserAutoSendAiReply(params.user)) return false;
  if (params.pageMode !== 'live_control') return false;
  if (params.isBackfill) return false;
  const ts = Number(params.commentTimestamp || 0);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const now = params.now ?? Date.now();
  const maxAgeMs = params.maxAgeMs ?? AUTO_SEND_AI_REPLY_MAX_COMMENT_AGE_MS;
  return now - ts <= maxAgeMs;
}

interface QueueEntry<T extends { comment: CommentItem; priority?: number }> {
  item: T;
  enqueuedAt: number;
  priority: number;
}

export interface AutoAiDraftQueueOptions<
  TItem extends { comment: CommentItem; priority?: number },
> {
  getSpacingMs: () => number;
  maxQueueSize?: number;
  maxAgeMs?: number;
  minYieldMs?: number;
  now?: () => number;
  processor: (item: TItem) => Promise<void>;
  onStatusChange?: (status: AutoAiQueueStatus) => void;
}

export function computeAutoAiPriority(comment: CommentItem, hasUserContext: boolean): number {
  let maxTagPriority = 0;
  for (const tag of comment.userTags || []) {
    const p = getBuyerTagMeta(tag).priority;
    if (p > maxTagPriority) maxTagPriority = p;
  }
  return maxTagPriority + (comment.isQuestion ? 15 : 0) + (hasUserContext ? 10 : 0);
}

export class AutoAiDraftQueue<
  TItem extends { comment: CommentItem; priority?: number } = AutoAiQueuedWorkItem,
> {
  private readonly getSpacingMs: () => number;
  private readonly maxQueueSize: number;
  private readonly maxAgeMs: number;
  private readonly minYieldMs: number;
  private readonly now: () => number;
  private readonly processor: (item: TItem) => Promise<void>;
  private readonly onStatusChange?: (status: AutoAiQueueStatus) => void;

  private pending: QueueEntry<TItem>[] = [];
  private processingCommentId: string | null = null;
  private processedIds = new Set<string>();
  private lastStartedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: AutoAiDraftQueueOptions<TItem>) {
    this.getSpacingMs = options.getSpacingMs;
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? 15);
    this.maxAgeMs = Math.max(5_000, options.maxAgeMs ?? 90_000);
    this.minYieldMs = Math.max(0, options.minYieldMs ?? 120);
    this.now = options.now ?? (() => Date.now());
    this.processor = options.processor;
    this.onStatusChange = options.onStatusChange;
  }

  private getClampedSpacingMs(): number {
    const raw = Number(this.getSpacingMs());
    if (!Number.isFinite(raw)) return 1500;
    return Math.max(400, Math.min(15_000, Math.round(raw)));
  }

  private rememberProcessed(commentId: string): void {
    if (!commentId) return;
    this.processedIds.add(commentId);
    while (this.processedIds.size > 500) {
      const oldest = this.processedIds.values().next().value;
      if (!oldest) break;
      this.processedIds.delete(oldest);
    }
  }

  private sortPending(): void {
    this.pending.sort((a, b) => b.priority - a.priority || a.enqueuedAt - b.enqueuedAt);
  }

  private pruneExpired(): boolean {
    if (this.pending.length === 0) return false;
    const currentNow = this.now();
    const before = this.pending.length;
    this.pending = this.pending.filter((entry) => currentNow - entry.enqueuedAt <= this.maxAgeMs);
    return this.pending.length !== before;
  }

  getStatus(): AutoAiQueueStatus {
    return {
      processingCommentId: this.processingCommentId,
      queuedCommentIds: this.pending.map((entry) => entry.item.comment.id),
      pendingCount: this.pending.length,
      spacingMs: this.getClampedSpacingMs(),
      updatedAt: this.now(),
    };
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }

  enqueue(item: TItem): boolean {
    const id = item?.comment?.id;
    if (!id) return false;
    if (
      this.processingCommentId === id ||
      this.processedIds.has(id) ||
      this.pending.some((entry) => entry.item.comment.id === id)
    ) {
      return false;
    }

    this.pruneExpired();
    this.pending.push({
      item,
      enqueuedAt: this.now(),
      priority: item.priority ?? 0,
    });
    this.sortPending();

    if (this.pending.length > this.maxQueueSize) {
      const minPriority = this.pending[this.pending.length - 1].priority;
      const evictIdx = this.pending.findIndex((entry) => entry.priority === minPriority);
      if (evictIdx !== -1) {
        const [evicted] = this.pending.splice(evictIdx, 1);
        if (evicted.item.comment.id === id) {
          this.emitStatus();
          return false;
        }
      }
    }

    this.emitStatus();
    this.scheduleNext();
    return true;
  }

  cancel(commentId: string): void {
    if (!commentId) return;
    this.rememberProcessed(commentId);
    const before = this.pending.length;
    this.pending = this.pending.filter((entry) => entry.item.comment.id !== commentId);
    if (this.pending.length !== before) {
      this.emitStatus();
    }
  }

  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const hadPending = this.pending.length > 0;
    this.pending = [];
    if (hadPending || this.processingCommentId !== null) {
      this.emitStatus();
    }
  }

  private scheduleNext(): void {
    if (this.processingCommentId !== null || this.timer !== null || this.pending.length === 0) {
      return;
    }
    const currentNow = this.now();
    const spacingMs = this.getClampedSpacingMs();
    const delay =
      this.lastStartedAt === 0
        ? 0
        : Math.max(this.minYieldMs, this.lastStartedAt + spacingMs - currentNow);

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drainNext();
    }, delay);
  }

  private async drainNext(): Promise<void> {
    if (this.processingCommentId !== null) return;
    const pruned = this.pruneExpired();
    if (this.pending.length === 0) {
      if (pruned) this.emitStatus();
      return;
    }

    const next = this.pending.shift();
    if (!next) return;

    const commentId = next.item.comment.id;
    this.processingCommentId = commentId;
    this.lastStartedAt = this.now();
    this.rememberProcessed(commentId);
    this.emitStatus();

    try {
      await this.processor(next.item);
    } catch {
      // Keep the serialized queue healthy even if an individual LLM request fails
    } finally {
      this.processingCommentId = null;
      this.emitStatus();
      this.scheduleNext();
    }
  }
}
