export const STRONG_RESUME_ACTION_WORDS = [
  '继续播放',
  '恢复播放',
  '点击继续',
  '点击恢复',
  '继续观看',
  '重新加载',
  '点击重试',
  '继续直播',
] as const;

export const PAUSE_PROMPT_HINT_WORDS = [
  '长时间无操作',
  '长时间未',
  '已暂停播放',
  '暂停播放',
  '累计节能',
  '连接已断开',
  '播放已暂停',
] as const;

export const BLOCKED_PROMO_WORDS = [
  '使用客户端',
  '免弹窗',
  '下载客户端',
  '打开客户端',
  '下载抖音',
  '打开抖音',
  '去登录',
  '立即登录',
  '充值',
] as const;

export const PLAYER_CONTROL_TOKENS = [
  '进入全屏',
  '退出全屏',
  '退出网页全屏',
  '开启小窗',
  '屏幕旋转',
  '原画',
  '超清',
  '高清',
  '标清',
  '倍速',
  '音量',
  '静音',
] as const;

export interface RectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ResumeCandidateDescriptor<T = unknown> {
  ref: T;
  text: string;
  ariaText: string;
  tagName: string;
  role: string;
  cursorPointer: boolean;
  inControlBar: boolean;
  dedicatedRecoveryControl: boolean;
  insidePauseCard: boolean;
  childCount: number;
  nestedButtonCount: number;
  rect: RectLike;
  selector: string;
}

export function normalizePromptText(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim();
}

export function isPausePromptHintText(rawText: string): boolean {
  const text = normalizePromptText(rawText);
  if (!text || text.length > 80) return false;
  return PAUSE_PROMPT_HINT_WORDS.some((word) => text.includes(word));
}

export function isBlockedPromoText(rawText: string): boolean {
  const text = normalizePromptText(rawText);
  if (!text) return false;
  return BLOCKED_PROMO_WORDS.some((word) => text.includes(word));
}

export function scoreResumeCandidate<T>(
  candidate: ResumeCandidateDescriptor<T>,
  viewport: { width: number; height: number },
  videoRect: RectLike | null,
  configKeywords: string[],
): { score: number; matchedText: string } | null {
  const textNorm = normalizePromptText(candidate.text);
  const ariaNorm = normalizePromptText(candidate.ariaText);
  const actionKeywords = configKeywords
    .map((k) => k.trim())
    .filter((k) => k.length >= 2 && !isPausePromptHintText(k));

  const ariaStrong = Boolean(
    ariaNorm &&
      (STRONG_RESUME_ACTION_WORDS.some((w) => ariaNorm.includes(w)) ||
        actionKeywords.some((kw) => ariaNorm.includes(kw))),
  );
  const textStrong = Boolean(
    textNorm && STRONG_RESUME_ACTION_WORDS.some((w) => textNorm.includes(w)),
  );
  const effectiveText = ariaStrong && !textStrong ? ariaNorm : textNorm || ariaNorm;

  if (!effectiveText || effectiveText.length < 2 || effectiveText.length > 28) return null;
  if (isBlockedPromoText(effectiveText)) return null;

  const tag = (candidate.tagName || '').toLowerCase();
  const role = (candidate.role || '').toLowerCase();
  const isActionTag = tag === 'button' || tag === 'a' || role === 'button';

  if (candidate.nestedButtonCount > 1) return null;
  if (candidate.childCount > 3 && !isActionTag) return null;

  const controlHits = PLAYER_CONTROL_TOKENS.filter((token) =>
    effectiveText.includes(token),
  ).length;
  if (controlHits >= 2) return null;

  const { rect } = candidate;
  const inBottomLeftScreen =
    rect.left < viewport.width * 0.65 && rect.bottom > viewport.height * 0.42;
  const inPlayerOverlay = Boolean(
    videoRect &&
      rect.left >= videoRect.left - 24 &&
      rect.right <= videoRect.right + 24 &&
      rect.top >= videoRect.top - 20 &&
      rect.bottom <= videoRect.bottom + 90,
  );
  if (!inBottomLeftScreen && !inPlayerOverlay) return null;

  const strongActionHit = STRONG_RESUME_ACTION_WORDS.find((w) => effectiveText.includes(w));
  const exactStrongAction = STRONG_RESUME_ACTION_WORDS.some((w) => effectiveText === w);
  const genericKeywordHit = actionKeywords.find((kw) => effectiveText.includes(kw));

  if (!strongActionHit && !genericKeywordHit) return null;

  if (
    candidate.inControlBar &&
    !strongActionHit &&
    !candidate.dedicatedRecoveryControl &&
    !candidate.insidePauseCard
  ) {
    return null;
  }

  if (
    effectiveText === '刷新' &&
    !candidate.dedicatedRecoveryControl &&
    !candidate.insidePauseCard
  ) {
    return null;
  }

  let score = 0;
  if (exactStrongAction) score += 1000;
  else if (strongActionHit) score += 600;
  else score += 180;

  if (candidate.insidePauseCard) score += 350;
  if (isActionTag) score += 220;
  if (candidate.cursorPointer) score += 80;
  if (candidate.dedicatedRecoveryControl) score += 60;
  if (effectiveText.length <= 8) score += 40;
  if (rect.left < viewport.width * 0.4 && rect.bottom > viewport.height * 0.6) {
    score += 30;
  }

  return { score, matchedText: effectiveText };
}

export function pickBestResumeCandidate<T>(
  candidates: ResumeCandidateDescriptor<T>[],
  viewport: { width: number; height: number },
  videoRect: RectLike | null,
  configKeywords: string[],
): { ref: T; text: string; selector: string; score: number } | null {
  let best: { ref: T; text: string; selector: string; score: number } | null = null;
  for (const candidate of candidates) {
    const scored = scoreResumeCandidate(candidate, viewport, videoRect, configKeywords);
    if (!scored) continue;
    if (!best || scored.score > best.score) {
      best = {
        ref: candidate.ref,
        text: scored.matchedText,
        selector: candidate.selector,
        score: scored.score,
      };
    }
  }
  return best;
}
