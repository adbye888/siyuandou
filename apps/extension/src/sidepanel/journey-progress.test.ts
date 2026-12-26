import { describe, expect, it } from 'vitest';
import type { BuyerJourneyStep, BuyerJourneyVersion } from '@douyin-assistant/shared';
import {
  buildStepStatusesFromSent,
  findNextUnsentStepIdx,
  normalizeWarmupKey,
  pickBestVersionAndProgress,
  shouldDeferAutoLinkSwitch,
} from './journey-progress.js';

function makeSteps(texts: string[], prefix = 's'): BuyerJourneyStep[] {
  const stages: BuyerJourneyStep['stage'][] = ['entry', 'specs', 'concerns', 'trust', 'closing'];
  return texts.map((text, idx) => ({
    stage: stages[idx % stages.length],
    stageLabel: `步骤${idx + 1}`,
    item: {
      id: `${prefix}_${idx}`,
      category: '暖场',
      text,
      enabled: true,
    },
  }));
}

function makeVersion(id: string, targetLinkNo: string, texts: string[]): BuyerJourneyVersion {
  return {
    id,
    title: `剧本 ${id}`,
    shortLabel: id,
    persona: 'style',
    personaLabel: '新买家',
    targetLinkNo,
    source: 'local',
    steps: makeSteps(texts, id),
  };
}

describe('journey-progress', () => {
  it('normalizes warmup keys ignoring whitespace and punctuation', () => {
    expect(normalizeWarmupKey(' 1号还有什么颜色？ ')).toBe('1号还有什么颜色');
    expect(normalizeWarmupKey('1号还有什么颜色!')).toBe('1号还有什么颜色');
  });

  it('restores step 3 and marks steps 1 & 2 sent after 1号 -> 4号 -> 1号', () => {
    const v1 = makeVersion('V1', '1号', [
      '1号还有什么颜色？',
      '1号高度多少厘米？',
      '1号挂冬天大衣稳吗？',
      '1号发什么快递包邮吗？',
      '行那我拍1号香槟金！',
    ]);
    const v2 = makeVersion('V2', '1号', [
      '1号有奶白色吗？',
      '1号底座占多大地方？',
      '1号需要自己安装吗？',
      '1号破损包赔吗？',
      '拍1号奶白现货啦',
    ]);

    const sentNorms = new Set([
      normalizeWarmupKey('1号还有什么颜色？'),
      normalizeWarmupKey('1号高度多少厘米'),
    ]);

    // Switching away from 1号 mid-journey (2/5 sent) must be deferred
    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: false,
        editingStep: false,
        stepIdx: 2,
        totalSteps: 5,
        sentCountInCurrent: 2,
        nextLinkKey: '4号',
        currentLinkKey: '1号',
      }),
    ).toBe(true);

    // Even if user manually switched to 4号 and back to 1号, pickBestVersionAndProgress restores step 3 (idx 2)
    const restored = pickBestVersionAndProgress([v1, v2], sentNorms, 0);
    expect(restored.versionIdx).toBe(0);
    expect(restored.nextUnsentIdx).toBe(2);
    expect(restored.sentCount).toBe(2);
    expect(restored.allSent).toBe(false);
    expect(restored.statuses).toEqual({
      0: { status: 'sent', note: '本场已发' },
      1: { status: 'sent', note: '本场已发' },
    });
  });

  it('auto-advances to V2 when all 5/5 steps of V1 on 1号 were already sent', () => {
    const v1Texts = [
      '1号还有什么颜色？',
      '1号高度多少厘米？',
      '1号挂冬天大衣稳吗？',
      '1号发什么快递包邮吗？',
      '行那我拍1号香槟金！',
    ];
    const v2Texts = [
      '1号有奶白色吗？',
      '1号底座占多大地方？',
      '1号需要自己安装吗？',
      '1号破损包赔吗？',
      '拍1号奶白现货啦',
    ];
    const v1 = makeVersion('V1', '1号', v1Texts);
    const v2 = makeVersion('V2', '1号', v2Texts);

    const sentNorms = new Set(v1Texts.map(normalizeWarmupKey));
    const picked = pickBestVersionAndProgress([v1, v2], sentNorms, 0);

    expect(picked.versionIdx).toBe(1);
    expect(picked.nextUnsentIdx).toBe(0);
    expect(picked.allSent).toBe(false);
    expect(picked.statuses).toEqual({});
  });

  it('never resets back to step 0 when every version is all sent', () => {
    const v1Texts = ['1号问题A', '1号问题B'];
    const v2Texts = ['1号问题C', '1号问题D'];
    const v1 = makeVersion('V1', '1号', v1Texts);
    const v2 = makeVersion('V2', '1号', v2Texts);
    const sentNorms = new Set([...v1Texts, ...v2Texts].map(normalizeWarmupKey));

    const picked = pickBestVersionAndProgress([v1, v2], sentNorms, 1);
    expect(picked.versionIdx).toBe(1);
    expect(picked.nextUnsentIdx).toBe(2);
    expect(picked.allSent).toBe(true);
    expect(picked.sentCount).toBe(2);
  });

  it('defers auto-switch on temporary empty popcard, mid-edit, mid-auto-run, or same link', () => {
    // Empty popcard never overwrites current script
    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: false,
        editingStep: false,
        stepIdx: 0,
        totalSteps: 5,
        sentCountInCurrent: 0,
        nextLinkKey: '',
        currentLinkKey: '1号',
      }),
    ).toBe(true);

    // Mid-edit never overwrites current script
    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: false,
        editingStep: true,
        stepIdx: 0,
        totalSteps: 5,
        sentCountInCurrent: 0,
        nextLinkKey: '4号',
        currentLinkKey: '1号',
      }),
    ).toBe(true);

    // Mid-auto-run never overwrites current script
    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: true,
        editingStep: false,
        stepIdx: 0,
        totalSteps: 5,
        sentCountInCurrent: 0,
        nextLinkKey: '4号',
        currentLinkKey: '1号',
      }),
    ).toBe(true);

    // Same link key defers
    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: false,
        editingStep: false,
        stepIdx: 0,
        totalSteps: 5,
        sentCountInCurrent: 0,
        nextLinkKey: '1号',
        currentLinkKey: '1号',
      }),
    ).toBe(true);

    // Sent count > 0 even if stepIdx stayed 0 still defers
    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: false,
        editingStep: false,
        stepIdx: 0,
        totalSteps: 5,
        sentCountInCurrent: 1,
        nextLinkKey: '4号',
        currentLinkKey: '1号',
      }),
    ).toBe(true);

    // Fresh unstarted script or completed script allows auto-switch
    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: false,
        editingStep: false,
        stepIdx: 0,
        totalSteps: 5,
        sentCountInCurrent: 0,
        nextLinkKey: '4号',
        currentLinkKey: '1号',
      }),
    ).toBe(false);

    expect(
      shouldDeferAutoLinkSwitch({
        autoRunning: false,
        editingStep: false,
        stepIdx: 5,
        totalSteps: 5,
        sentCountInCurrent: 5,
        nextLinkKey: '4号',
        currentLinkKey: '1号',
      }),
    ).toBe(false);
  });

  it('finds first unsent step even when later steps were sent out of order', () => {
    const steps = makeSteps(['问题1', '问题2', '问题3']);
    const sent = new Set([normalizeWarmupKey('问题1'), normalizeWarmupKey('问题3')]);
    const progress = buildStepStatusesFromSent(steps, sent);
    expect(progress.nextUnsentIdx).toBe(1);
    expect(progress.sentCount).toBe(2);
    expect(progress.allSent).toBe(false);
    expect(progress.statuses).toEqual({
      0: { status: 'sent', note: '本场已发' },
      2: { status: 'sent', note: '本场已发' },
    });
  });

  it('findNextUnsentStepIdx skips non-contiguous sent steps and returns steps.length at end', () => {
    const steps = makeSteps(['问题1', '问题2', '问题3', '问题4']);
    const statuses: Record<number, { status?: string }> = {
      0: { status: 'sent' },
      2: { status: 'sent' },
    };
    const sent = new Set([normalizeWarmupKey('问题1'), normalizeWarmupKey('问题3')]);

    expect(findNextUnsentStepIdx(steps, statuses, sent, 0)).toBe(1);
    expect(findNextUnsentStepIdx(steps, statuses, sent, 2)).toBe(3);
    expect(findNextUnsentStepIdx(steps, statuses, sent, -2)).toBe(1);

    statuses[3] = { status: 'sent' };
    sent.add(normalizeWarmupKey('问题4'));
    expect(findNextUnsentStepIdx(steps, statuses, sent, 1)).toBe(1);
    expect(findNextUnsentStepIdx(steps, statuses, sent, 2)).toBe(4);
  });

  it('findNextUnsentStepIdx allows re-send when a previously sent step is edited to new text', () => {
    const steps = makeSteps(['问题1-改写后', '问题2', '问题3']);
    const statuses: Record<number, { status?: string }> = {
      1: { status: 'sent' },
      2: { status: 'sent' },
    };
    const sent = new Set([
      normalizeWarmupKey('问题1'),
      normalizeWarmupKey('问题2'),
      normalizeWarmupKey('问题3'),
    ]);

    expect(findNextUnsentStepIdx(steps, statuses, sent, 0)).toBe(0);
    expect(findNextUnsentStepIdx(steps, statuses, sent, 1)).toBe(3);
  });
});
