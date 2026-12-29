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

  it('picks "恢复" button in Douyin Live Control centered inactivity protection modal and ignores × close', () => {
    const consoleViewport = { width: 1920, height: 1080 };
    const keywords = createDefaultStreamKeepaliveConfig().promptKeywords;
    const candidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('modal_close', {
        text: '×',
        ariaText: 'Close',
        tagName: 'button',
        cursorPointer: true,
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 910, right: 932, top: 432, bottom: 454, width: 22, height: 22 },
        selector: 'button.arco-modal-close-icon',
      }),
      makeCandidate('modal_title', {
        text: '检测到您长时间未操作',
        tagName: 'div',
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 720, right: 900, top: 435, bottom: 460, width: 180, height: 25 },
      }),
      makeCandidate('modal_body', {
        text: '为保障您的账号安全，系统已自动唤起保护机制',
        tagName: 'div',
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 720, right: 930, top: 472, bottom: 500, width: 210, height: 28 },
      }),
      makeCandidate('modal_recover_btn', {
        text: '恢复',
        tagName: 'button',
        cursorPointer: true,
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 840, right: 904, top: 520, bottom: 552, width: 64, height: 32 },
        selector: 'button.ant-btn-primary',
      }),
    ];

    const chosen = pickBestResumeCandidate(candidates, consoleViewport, null, keywords);
    expect(chosen).not.toBeNull();
    expect(chosen?.ref).toBe('modal_recover_btn');
    expect(chosen?.text).toBe('恢复');
  });

  it('normalizes Ant/Arco space-inserted "恢 复" button text inside protection modal', () => {
    const consoleViewport = { width: 1920, height: 1080 };
    const keywords = createDefaultStreamKeepaliveConfig().promptKeywords;
    const candidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('modal_spaced_recover', {
        text: '恢 复',
        tagName: 'button',
        cursorPointer: true,
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 840, right: 904, top: 520, bottom: 552, width: 64, height: 32 },
      }),
    ];

    const chosen = pickBestResumeCandidate(candidates, consoleViewport, null, keywords);
    expect(chosen?.ref).toBe('modal_spaced_recover');
    expect(chosen?.text).toBe('恢复');
  });

  it('never clicks bare "恢复" or close/cancel buttons outside or inside non-recovery flows', () => {
    const consoleViewport = { width: 1920, height: 1080 };
    const keywords = createDefaultStreamKeepaliveConfig().promptKeywords;

    const outsideCandidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('outside_recover', {
        text: '恢复',
        tagName: 'button',
        cursorPointer: true,
        inControlBar: false,
        insidePauseCard: false,
        dedicatedRecoveryControl: false,
        rect: { left: 840, right: 904, top: 520, bottom: 552, width: 64, height: 32 },
      }),
      makeCandidate('outside_restore_default', {
        text: '恢复默认',
        tagName: 'button',
        cursorPointer: true,
        inControlBar: false,
        insidePauseCard: false,
        rect: { left: 200, right: 280, top: 700, bottom: 730, width: 80, height: 30 },
      }),
    ];
    expect(pickBestResumeCandidate(outsideCandidates, consoleViewport, null, keywords)).toBeNull();

    const destructiveModalCandidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('modal_close_word', {
        text: '关闭',
        tagName: 'button',
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 840, right: 904, top: 520, bottom: 552, width: 64, height: 32 },
      }),
      makeCandidate('modal_cancel', {
        text: '取消',
        tagName: 'button',
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 760, right: 824, top: 520, bottom: 552, width: 64, height: 32 },
      }),
      makeCandidate('modal_stop_live', {
        text: '下播',
        tagName: 'button',
        inControlBar: false,
        insidePauseCard: true,
        rect: { left: 910, right: 974, top: 520, bottom: 552, width: 64, height: 32 },
      }),
    ];
    expect(
      pickBestResumeCandidate(destructiveModalCandidates, consoleViewport, null, keywords),
    ).toBeNull();
  });

  it('blocks generic "刷新" substring buttons outside pause card and promo/close conflicts between text and aria', () => {
    const consoleViewport = { width: 1920, height: 1080 };
    const keywords = [...createDefaultStreamKeepaliveConfig().promptKeywords, '刷新'];

    const blockedCandidates: ResumeCandidateDescriptor<string>[] = [
      makeCandidate('refresh_list', {
        text: '刷新列表',
        tagName: 'button',
        cursorPointer: true,
        inControlBar: false,
        dedicatedRecoveryControl: false,
        insidePauseCard: false,
        rect: { left: 100, right: 200, top: 700, bottom: 732, width: 100, height: 32 },
      }),
      makeCandidate('promo_text_strong_aria', {
        text: '使用客户端免弹窗',
        ariaText: '继续播放',
        tagName: 'button',
        cursorPointer: true,
        insidePauseCard: true,
        rect: { left: 100, right: 220, top: 700, bottom: 732, width: 120, height: 32 },
      }),
      makeCandidate('strong_text_promo_aria', {
        text: '继续播放',
        ariaText: '下载客户端免弹窗',
        tagName: 'button',
        cursorPointer: true,
        insidePauseCard: true,
        rect: { left: 100, right: 220, top: 700, bottom: 732, width: 120, height: 32 },
      }),
      makeCandidate('close_text_strong_aria', {
        text: '关闭',
        ariaText: '继续播放',
        tagName: 'button',
        cursorPointer: true,
        insidePauseCard: true,
        rect: { left: 100, right: 180, top: 700, bottom: 732, width: 80, height: 32 },
      }),
    ];

    expect(
      pickBestResumeCandidate(blockedCandidates, consoleViewport, videoRect, keywords),
    ).toBeNull();
  });
});
