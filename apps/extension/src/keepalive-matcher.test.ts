import { createDefaultStreamKeepaliveConfig } from '@douyin-assistant/shared';
import { describe, expect, it } from 'vitest';
import {
  pickBestResumeCandidate,
  type ResumeCandidateDescriptor,
} from './content/keepalive-matcher.js';

function makeCandidate(
  id: string,
  overrides: Partial<ResumeCandidateDescriptor<string>>,
): ResumeCandidateDescriptor<string> {
  return {
    ref: id,
    text: '',
    ariaText: '',
    tagName: 'div',
    role: '',
    cursorPointer: false,
    inControlBar: true,
    dedicatedRecoveryControl: false,
    insidePauseCard: false,
    childCount: 0,
    nestedButtonCount: 0,
    rect: { left: 20, right: 160, top: 680, bottom: 720, width: 140, height: 40 },
    selector: `div#${id}`,
    ...overrides,
  };
}

describe('pickBestResumeCandidate for Douyin idle pause popup', () => {
  const viewport = { width: 1440, height: 900 };
  const videoRect = { left: 10, right: 900, top: 60, bottom: 860, width: 890, height: 800 };
  const legacyKeywords = createDefaultStreamKeepaliveConfig().promptKeywords.filter(
    (k) => k !== '长时间无操作' && k !== '已暂停播放' && k !== '累计节能',
  );

  it('picks "继续播放" inside player controls instead of title text or "使用客户端免弹窗"', () => {
    const candidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('title', {
        text: '长时间无操作，已暂停播放',
        insidePauseCard: true,
        inControlBar: true,
        rect: { left: 20, right: 210, top: 640, bottom: 664, width: 190, height: 24 },
      }),
      makeCandidate('energy', {
        text: '累计节能 1 分钟',
        insidePauseCard: true,
        inControlBar: true,
        rect: { left: 20, right: 150, top: 666, bottom: 686, width: 130, height: 20 },
      }),
      makeCandidate('resume_btn', {
        text: '继续播放',
        tagName: 'button',
        cursorPointer: true,
        insidePauseCard: true,
        inControlBar: true,
        rect: { left: 20, right: 110, top: 694, bottom: 726, width: 90, height: 32 },
        selector: 'button.resume-btn',
      }),
      makeCandidate('promo_btn', {
        text: '使用客户端免弹窗',
        tagName: 'button',
        cursorPointer: true,
        insidePauseCard: true,
        inControlBar: true,
        rect: { left: 118, right: 230, top: 694, bottom: 726, width: 112, height: 32 },
        selector: 'button.promo-btn',
      }),
    ];

    const chosen = pickBestResumeCandidate(candidates, viewport, videoRect, legacyKeywords);
    expect(chosen).not.toBeNull();
    expect(chosen?.ref).toBe('resume_btn');
    expect(chosen?.text).toBe('继续播放');
  });

  it('works when "继续播放" is a clickable div without <button> tag', () => {
    const candidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('title_div', {
        text: '长时间无操作，已暂停播放',
        insidePauseCard: true,
        inControlBar: true,
      }),
      makeCandidate('resume_div', {
        text: '继续播放',
        tagName: 'div',
        cursorPointer: true,
        insidePauseCard: true,
        inControlBar: true,
        selector: 'div.resume-pill',
      }),
    ];

    const chosen = pickBestResumeCandidate(candidates, viewport, videoRect, legacyKeywords);
    expect(chosen?.ref).toBe('resume_div');
  });

  it('never picks "使用客户端免弹窗" or generic control bar "刷新"', () => {
    const candidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('promo_only', {
        text: '使用客户端免弹窗',
        tagName: 'button',
        insidePauseCard: true,
      }),
      makeCandidate('bar_refresh', {
        text: '刷新',
        tagName: 'button',
        inControlBar: true,
        dedicatedRecoveryControl: false,
        insidePauseCard: false,
      }),
      makeCandidate('control_combo', {
        text: '原画 进入全屏 音量',
        tagName: 'div',
        inControlBar: false,
      }),
    ];

    expect(pickBestResumeCandidate(candidates, viewport, videoRect, legacyKeywords)).toBeNull();
  });

  it('still picks dedicated player reload button when error overlay appears', () => {
    const candidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('reload_btn', {
        text: '重新加载',
        tagName: 'div',
        role: 'button',
        inControlBar: true,
        dedicatedRecoveryControl: true,
        cursorPointer: true,
        selector: 'div.xgplayer-reload',
      }),
    ];

    const chosen = pickBestResumeCandidate(candidates, viewport, videoRect, legacyKeywords);
    expect(chosen?.ref).toBe('reload_btn');
    expect(chosen?.text).toBe('重新加载');
  });
});
