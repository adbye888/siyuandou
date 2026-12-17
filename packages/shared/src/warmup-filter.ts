import { isLegacyBuiltinWarmupText } from './store-presets.js';
import type {
  AssistantStateBundle,
  CommentItem,
  TopicMessageKind,
  WarmupTopicItem,
} from './types.js';

export interface WarmupFilterContext {
  warmupNicknames?: string[];
  warmupTexts?: string[];
  recentSubmittedWarmupTexts?: string[];
}

const GENERIC_NON_WARMUP_NAMES = new Set([
  '观众',
  '匿名观众',
  '系统提示',
  '系统消息',
  '我',
  '主播',
  '主播我',
  '管理员',
  '房管',
  '场控',
  '自动回复',
  '自动回复我',
  '智能回复',
  '智能客服',
  '客服',
  '官方',
  '本店主播',
  '店铺主播',
]);

export function normalizeWarmupNickname(raw?: string): string {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[：:]\s*$/, '')
    .trim();
}

export function normalizeWarmupTextKey(raw?: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\s~～!！?？,，.。、:：;；"'“”‘’()（）[\]【】\-—_·/]+/g, '')
    .trim();
}

export function isLikelyUnmaskedNickname(author?: string): boolean {
  const clean = normalizeWarmupNickname(author);
  if (clean.length < 2 || clean.length > 40) return false;
  if (clean.includes('*') || clean.includes('＊')) return false;
  if (GENERIC_NON_WARMUP_NAMES.has(clean)) return false;
  return true;
}

export function sanitizeWarmupAccountNicknames(raw?: unknown): string[] {
  const rawEntries: unknown[] =
    typeof raw === 'string'
      ? [raw]
      : Array.isArray(raw)
        ? raw
        : [];
  if (rawEntries.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of rawEntries) {
    const parts = String(entry ?? '').split(/[,，;；\r\n]+/);
    for (const part of parts) {
      const clean = normalizeWarmupNickname(part);
      if (!clean || clean.length > 40) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= 100) return out;
    }
  }
  return out;
}

export function collectAllWarmupAccountNicknames(
  state?: Pick<AssistantStateBundle, 'filterConfig' | 'stores'>,
): string[] {
  if (!state) return [];
  const collected: string[] = [
    ...(state.filterConfig?.warmupAccountNicknames || []),
  ];
  for (const store of state.stores || []) {
    if (store.filterConfig?.warmupAccountNicknames?.length) {
      collected.push(...store.filterConfig.warmupAccountNicknames);
    }
  }
  return sanitizeWarmupAccountNicknames(collected);
}

export function collectAllStoreWarmupTexts(
  state?: Pick<AssistantStateBundle, 'warmups' | 'stores'>,
): string[] {
  if (!state) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const pushList = (list?: WarmupTopicItem[]) => {
    for (const item of list || []) {
      if (!item || item.enabled === false) continue;
      const text = String(item.text || '').trim();
      const key = normalizeWarmupTextKey(text);
      if (key.length < 4 || seen.has(key)) continue;
      seen.add(key);
      out.push(text);
    }
  };
  pushList(state.warmups);
  for (const store of state.stores || []) {
    pushList(store.warmups);
  }
  return out;
}

export function isExactWarmupTextMatch(
  text: string,
  warmupTexts?: string[],
  minCoreLength = 10,
): boolean {
  const cleanText = String(text || '').trim();
  if (!cleanText) return false;
  if (isLegacyBuiltinWarmupText(cleanText)) return true;
  if (!warmupTexts || warmupTexts.length === 0) return false;
  const targetKey = normalizeWarmupTextKey(cleanText);
  if (targetKey.length < minCoreLength) return false;
  for (const w of warmupTexts) {
    if (normalizeWarmupTextKey(w) === targetKey) {
      return true;
    }
  }
  return false;
}

export function isWarmupAccountMessage(
  rec: Pick<CommentItem, 'text'> &
    Partial<Pick<CommentItem, 'author' | 'isAnchor' | 'isSystem' | 'isWarmupAccount'>> & {
      messageKind?: TopicMessageKind;
    },
  ctx?: WarmupFilterContext,
): boolean {
  if (rec.isSystem || rec.isAnchor) return false;
  if (rec.isWarmupAccount || rec.messageKind === 'warmup_account') return true;
  const authorKey = normalizeWarmupNickname(rec.author).toLowerCase();
  if (authorKey && ctx?.warmupNicknames?.length) {
    for (const nick of ctx.warmupNicknames) {
      if (normalizeWarmupNickname(nick).toLowerCase() === authorKey) {
        return true;
      }
    }
  }
  if (
    ctx?.recentSubmittedWarmupTexts?.length &&
    isExactWarmupTextMatch(rec.text, ctx.recentSubmittedWarmupTexts, 4)
  ) {
    return true;
  }
  // Static warmup library exact match uses >= 10 core chars (or any legacy verbose builtin)
  // so short real-buyer questions like "3号多少钱" or "1号还有优惠吗" are never falsely hidden.
  return isExactWarmupTextMatch(rec.text, ctx?.warmupTexts, 10);
}

export function detectWarmupAccountNicknameFromMessage(
  rec: {
    author?: string;
    text: string;
    isAnchor?: boolean;
    isSystem?: boolean;
  },
  warmupTexts?: string[],
  recentSubmittedWarmupTexts?: string[],
): string | null {
  if (rec.isAnchor || rec.isSystem) return null;
  if (!isLikelyUnmaskedNickname(rec.author)) return null;
  const matchedRecent =
    Boolean(recentSubmittedWarmupTexts?.length) &&
    isExactWarmupTextMatch(rec.text, recentSubmittedWarmupTexts, 4);
  const matchedLibrary = isExactWarmupTextMatch(rec.text, warmupTexts, 8);
  if (!matchedRecent && !matchedLibrary) return null;
  return normalizeWarmupNickname(rec.author);
}
