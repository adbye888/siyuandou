import {
  normalizeText,
  type BuyerJourneyStep,
  type BuyerJourneyVersion,
} from '@douyin-assistant/shared';

export interface JourneySentStatus {
  status: 'sent';
  note: string;
}

export interface JourneyStepProgress {
  statuses: Record<number, JourneySentStatus>;
  nextUnsentIdx: number;
  sentCount: number;
  allSent: boolean;
}

export interface PickedVersionProgress extends JourneyStepProgress {
  versionIdx: number;
}

export function normalizeWarmupKey(text: string): string {
  return normalizeText(text || '');
}

export function buildStepStatusesFromSent(
  steps: BuyerJourneyStep[],
  sentNorms: ReadonlySet<string>,
): JourneyStepProgress {
  const statuses: Record<number, JourneySentStatus> = {};
  let nextUnsentIdx = -1;
  let sentCount = 0;

  for (let i = 0; i < steps.length; i += 1) {
    const key = normalizeWarmupKey(steps[i]?.item?.text || '');
    if (key && sentNorms.has(key)) {
      statuses[i] = { status: 'sent', note: '本场已发' };
      sentCount += 1;
    } else if (nextUnsentIdx === -1) {
      nextUnsentIdx = i;
    }
  }

  if (nextUnsentIdx === -1) {
    nextUnsentIdx = steps.length;
  }

  const allSent = steps.length > 0 && nextUnsentIdx >= steps.length;
  return { statuses, nextUnsentIdx, sentCount, allSent };
}

export function pickBestVersionAndProgress(
  versions: BuyerJourneyVersion[],
  sentNorms: ReadonlySet<string>,
  preferredIdx = 0,
): PickedVersionProgress {
  if (versions.length === 0) {
    return {
      versionIdx: 0,
      statuses: {},
      nextUnsentIdx: 0,
      sentCount: 0,
      allSent: false,
    };
  }

  const safePreferred = Math.max(0, Math.min(preferredIdx, versions.length - 1));
  const prefSteps = versions[safePreferred]?.steps || [];
  const prefProgress = buildStepStatusesFromSent(prefSteps, sentNorms);

  if (prefSteps.length > 0 && !prefProgress.allSent) {
    return { versionIdx: safePreferred, ...prefProgress };
  }

  for (let i = 0; i < versions.length; i += 1) {
    if (i === safePreferred) continue;
    const candidateSteps = versions[i]?.steps || [];
    if (candidateSteps.length === 0) continue;
    const candidateProgress = buildStepStatusesFromSent(candidateSteps, sentNorms);
    if (!candidateProgress.allSent) {
      return { versionIdx: i, ...candidateProgress };
    }
  }

  return { versionIdx: safePreferred, ...prefProgress };
}

export function shouldDeferAutoLinkSwitch(params: {
  autoRunning: boolean;
  editingStep: boolean;
  stepIdx: number;
  totalSteps: number;
  sentCountInCurrent: number;
  nextLinkKey: string;
  currentLinkKey: string;
}): boolean {
  if (params.autoRunning) return true;
  if (params.editingStep) return true;
  if (!params.nextLinkKey.trim()) return true;
  if (params.nextLinkKey === params.currentLinkKey) return true;
  if ((params.stepIdx > 0 || params.sentCountInCurrent > 0) && params.stepIdx < params.totalSteps) {
    return true;
  }
  return false;
}

export function findNextUnsentStepIdx(
  steps: BuyerJourneyStep[],
  statuses: Record<number, { status?: string }>,
  sentNorms: ReadonlySet<string>,
  startIdx: number,
): number {
  const start = Math.max(0, startIdx);
  for (let i = start; i < steps.length; i += 1) {
    const status = statuses[i]?.status;
    const key = normalizeWarmupKey(steps[i]?.item?.text || '');
    if (status !== 'sent' && (!key || !sentNorms.has(key))) {
      return i;
    }
  }
  return steps.length;
}
