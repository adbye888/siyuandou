export const STRONG_RESUME_ACTION_WORDS = [
  '继续播放',
  '恢复播放',
  '点击继续',
  '点击恢复',
  '继续观看',
  '重新加载',
  '点击重试',
  '继续直播',
  '立即恢复',
  '恢复连接',
  '重新连接',
] as const;

export const MODAL_RESUME_ACTION_WORDS = [
  '恢复',
  '立即恢复',
  '点击恢复',
  '继续操作',
  '恢复连接',
  '重新连接',
  '继续直播',
  '继续播放',
  '恢复播放',
  '继续观看',
  '继续',
  '确定',
  '知道了',
] as const;

export const PAUSE_PROMPT_HINT_WORDS = [
  '长时间无操作',
  '检测到您长时间未操作',
  '长时间未操作',
  '长时间未',
  '自动唤起保护机制',
  '唤起保护机制',
  '保障您的账号安全',
  '系统已自动唤起',
  '已暂停播放',
  '暂停播放',
  '累计节能',
  '连接已断开',
  '播放已暂停',
] as const;

export const BLOCKED_MODAL_ACTION_WORDS = [
  '关闭',
  '取消',
  '退出',
  '退出登录',
  '下播',
  '结束直播',
  '离开',
  '暂不',
  '不再提示',
  'close',
  'cancel',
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

export function compactPromptText(text: string): string {
  return normalizePromptText(text).replace(/\s+/g, '');
}

export function isPausePromptHintText(rawText: string): boolean {
  const text = normalizePromptText(rawText);
  if (!text || text.length > 100) return false;
  return PAUSE_PROMPT_HINT_WORDS.some((word) => text.includes(word));
}

export function isBlockedPromoText(rawText: string): boolean {
  const text = normalizePromptText(rawText);
  if (!text) return false;
  return BLOCKED_PROMO_WORDS.some((word) => text.includes(word));
}

export function isBlockedModalActionText(rawText: string, ariaText = ''): boolean {
  const compact = compactPromptText(rawText).toLowerCase();
  const ariaCompact = compactPromptText(ariaText).toLowerCase();
  if (compact === '×' || compact === '✕' || compact === '✖' || compact === 'x') {
    return true;
  }
  return BLOCKED_MODAL_ACTION_WORDS.some(
    (word) =>
      compact === word ||
      compact.startsWith(word) ||
      ariaCompact === word ||
      ariaCompact.includes(word),
  );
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

  const ariaCompact = compactPromptText(ariaNorm);
  const textCompact = compactPromptText(textNorm);

  const ariaStrong = Boolean(
    ariaCompact &&
      (STRONG_RESUME_ACTION_WORDS.some((w) => ariaCompact.includes(w)) ||
        actionKeywords.some((kw) => ariaCompact.includes(compactPromptText(kw)))),
  );
  const textStrong = Boolean(
    textCompact && STRONG_RESUME_ACTION_WORDS.some((w) => textCompact.includes(w)),
  );
  const effectiveText = ariaStrong && !textStrong ? ariaNorm : textNorm || ariaNorm;
  const compactText = compactPromptText(effectiveText);

  if (!compactText || compactText.length < 2 || effectiveText.length > 28) return null;
  if (isBlockedPromoText(textNorm) || isBlockedPromoText(ariaNorm)) return null;
  if (isBlockedModalActionText(textNorm, ariaNorm)) return null;

  const tag = (candidate.tagName || '').toLowerCase();
  const role = (candidate.role || '').toLowerCase();
  const isActionTag = tag === 'button' || tag === 'a' || role === 'button';

  if (candidate.nestedButtonCount > 1) return null;
  if (candidate.childCount > 3 && !isActionTag) return null;

  const controlHits = PLAYER_CONTROL_TOKENS.filter((token) =>
    compactText.includes(token),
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
  if (!candidate.insidePauseCard && !inBottomLeftScreen && !inPlayerOverlay) return null;

  const strongActionHit = STRONG_RESUME_ACTION_WORDS.find((w) => compactText.includes(w));
  const exactStrongAction = STRONG_RESUME_ACTION_WORDS.some((w) => compactText === w);
  const exactModalAction =
    candidate.insidePauseCard && MODAL_RESUME_ACTION_WORDS.some((w) => compactText === w);
  const genericKeywordHit = actionKeywords.find((kw) =>
    compactText.includes(compactPromptText(kw)),
  );

  if (!strongActionHit && !exactModalAction && !genericKeywordHit) return null;

  if (
    compactText === '恢复' &&
    !candidate.insidePauseCard &&
    !candidate.dedicatedRecoveryControl
  ) {
    return null;
  }

  if (
    candidate.inControlBar &&
    !strongActionHit &&
    !exactModalAction &&
    !candidate.dedicatedRecoveryControl &&
    !candidate.insidePauseCard
  ) {
    return null;
  }

  if (
    (compactText === '刷新' ||
      (genericKeywordHit && compactPromptText(genericKeywordHit) === '刷新')) &&
    !strongActionHit &&
    !exactModalAction &&
    !candidate.dedicatedRecoveryControl &&
    !candidate.insidePauseCard
  ) {
    return null;
  }

  let score = 0;
  if (exactStrongAction) score += 1000;
  else if (exactModalAction) score += 950;
  else if (strongActionHit) score += 600;
  else score += 180;

  if (candidate.insidePauseCard) score += 350;
  if (isActionTag) score += 220;
  if (candidate.cursorPointer) score += 80;
  if (candidate.dedicatedRecoveryControl) score += 60;
  if (compactText.length <= 8) score += 40;
  if (rect.left < viewport.width * 0.4 && rect.bottom > viewport.height * 0.6) {
    score += 30;
  }

  return { score, matchedText: exactModalAction ? compactText : effectiveText };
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
