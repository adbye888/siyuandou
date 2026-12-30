import { describe, expect, it } from 'vitest';
import { createDefaultLiveAutomationConfig } from '@douyin-assistant/shared';
import {
  flushPendingDraftsIntoConfig,
  hasPendingCommentDrafts,
  parsePositiveIndicesText,
} from './liveAutomationDrafts';

describe('liveAutomationDrafts', () => {
  it('detects uncommitted comment drafts accurately', () => {
    expect(
      hasPendingCommentDrafts({ newGroupName: '   ', newItemText: '', bulkPasteText: '\n  ' }),
    ).toBe(false);
    expect(
      hasPendingCommentDrafts({ newGroupName: '主推组', newItemText: '', bulkPasteText: '' }),
    ).toBe(true);
    expect(
      hasPendingCommentDrafts({ newGroupName: '', newItemText: '欢迎进入直播间', bulkPasteText: '' }),
    ).toBe(true);
    expect(
      hasPendingCommentDrafts({ newGroupName: '', newItemText: '', bulkPasteText: '第一条\n第二条' }),
    ).toBe(true);
  });

  it('creates 默认发评组 and populates items when no groups exist yet', () => {
    const base = createDefaultLiveAutomationConfig();
    base.commentGroups = [];
    base.autoComment.activeGroupId = '';

    const result = flushPendingDraftsIntoConfig(
      base,
      {
        selectedGroupId: '',
        newGroupName: '',
        newItemText: '  欢迎新进来的宝宝  ',
        bulkPasteText: '1号链接限时立减\n\n  点赞加关注  ',
        pinIndicesDraft: '2, 1',
      },
      { now: 1700000000000, createGroupId: () => 'cg_default' },
    );

    expect(result.changed).toBe(true);
    expect(result.createdGroupId).toBe('cg_default');
    expect(result.nextSelectedGroupId).toBe('cg_default');
    expect(result.addedItemCount).toBe(3);
    expect(result.config.commentGroups).toEqual([
      {
        id: 'cg_default',
        name: '默认发评组',
        items: ['欢迎新进来的宝宝', '1号链接限时立减', '点赞加关注'],
        updatedAt: 1700000000000,
      },
    ]);
    expect(result.config.autoComment.activeGroupId).toBe('cg_default');
    expect(result.config.autoComment.autoPinIndices).toEqual([1, 2]);
    // Must not mutate original config
    expect(base.commentGroups).toEqual([]);
  });

  it('uses newGroupName when creating the first group together with comment lines', () => {
    const base = createDefaultLiveAutomationConfig();
    base.commentGroups = [];
    base.autoComment.activeGroupId = '';

    const result = flushPendingDraftsIntoConfig(
      base,
      {
        selectedGroupId: '',
        newGroupName: ' 主推逼单组 ',
        newItemText: '最后 5 单抓紧拍',
        bulkPasteText: '',
        pinIndicesDraft: '',
      },
      { now: 1700000000100, createGroupId: () => 'cg_first' },
    );

    expect(result.changed).toBe(true);
    expect(result.createdGroupId).toBe('cg_first');
    expect(result.nextSelectedGroupId).toBe('cg_first');
    expect(result.config.commentGroups).toEqual([
      {
        id: 'cg_first',
        name: '主推逼单组',
        items: ['最后 5 单抓紧拍'],
        updatedAt: 1700000000100,
      },
    ]);
    expect(result.config.autoComment.activeGroupId).toBe('cg_first');
  });

  it('appends newItemText & bulkPasteText to selected group and creates a separate new group when newGroupName is unique', () => {
    const base = createDefaultLiveAutomationConfig();
    base.commentGroups = [
      { id: 'cg_a', name: '暖场组', items: ['老话术1'], updatedAt: 100 },
      { id: 'cg_b', name: '促单组', items: ['促单1'], updatedAt: 200 },
    ];
    base.autoComment.activeGroupId = 'cg_a';

    const result = flushPendingDraftsIntoConfig(
      base,
      {
        selectedGroupId: 'cg_b',
        newGroupName: '福利组',
        newItemText: '促单2',
        bulkPasteText: '促单3\r\n   \r\n促单4',
        pinIndicesDraft: '',
      },
      { now: 1700000000200, createGroupId: () => 'cg_new' },
    );

    expect(result.changed).toBe(true);
    expect(result.createdGroupId).toBe('cg_new');
    expect(result.nextSelectedGroupId).toBe('cg_new');
    expect(result.addedItemCount).toBe(3);
    expect(result.config.commentGroups.map((g) => g.name)).toEqual(['暖场组', '促单组', '福利组']);
    expect(result.config.commentGroups[1].items).toEqual(['促单1', '促单2', '促单3', '促单4']);
    expect(result.config.commentGroups[2].items).toEqual([]);
    expect(result.config.autoComment.activeGroupId).toBe('cg_a');
    // Original arrays remain untouched
    expect(base.commentGroups[1].items).toEqual(['促单1']);
  });

  it('skips creating a duplicate group name while preserving existing config when nothing else changed', () => {
    const base = createDefaultLiveAutomationConfig();
    base.commentGroups = [{ id: 'cg_a', name: '主推组', items: ['话术A'], updatedAt: 100 }];
    base.autoComment.activeGroupId = 'cg_a';
    base.autoComment.autoPinIndices = [1];

    const result = flushPendingDraftsIntoConfig(
      base,
      {
        selectedGroupId: 'cg_a',
        newGroupName: ' 主推组 ',
        newItemText: '',
        bulkPasteText: '',
        pinIndicesDraft: '1',
      },
      { now: 1700000000300, createGroupId: () => 'cg_should_not_use' },
    );

    expect(result.changed).toBe(false);
    expect(result.ignoredDuplicateGroupName).toBe(true);
    expect(result.createdGroupId).toBeNull();
    expect(result.config).toBe(base);
    expect(result.config.commentGroups).toHaveLength(1);
  });

  it('flushes pinIndicesDraft differences and normalizes separators & ordering', () => {
    const base = createDefaultLiveAutomationConfig();
    base.commentGroups = [{ id: 'cg_a', name: '主推组', items: ['1', '2', '3'], updatedAt: 100 }];
    base.autoComment.activeGroupId = 'cg_a';
    base.autoComment.autoPinIndices = [1];

    expect(parsePositiveIndicesText('3，1、2; 0 -1 abc 2')).toEqual([3, 1, 2]);

    const result = flushPendingDraftsIntoConfig(base, {
      selectedGroupId: 'cg_a',
      newGroupName: '',
      newItemText: '',
      bulkPasteText: '',
      pinIndicesDraft: '3，1、2',
    });

    expect(result.changed).toBe(true);
    expect(result.config.autoComment.autoPinIndices).toEqual([1, 2, 3]);
  });

  it('sets activeGroupId when adding items to an existing group while activeGroupId was empty', () => {
    const base = createDefaultLiveAutomationConfig();
    base.commentGroups = [{ id: 'cg_a', name: '主推组', items: [], updatedAt: 100 }];
    base.autoComment.activeGroupId = '';

    const result = flushPendingDraftsIntoConfig(
      base,
      {
        selectedGroupId: 'cg_a',
        newGroupName: '',
        newItemText: '第一条评论',
        bulkPasteText: '',
        pinIndicesDraft: '',
      },
      { now: 1700000000400 },
    );

    expect(result.changed).toBe(true);
    expect(result.config.autoComment.activeGroupId).toBe('cg_a');
    expect(result.config.commentGroups[0].items).toEqual(['第一条评论']);
  });
});
