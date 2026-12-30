import {
  generateId,
  type AutoCommentGroup,
  type LiveAutomationConfig,
} from '@douyin-assistant/shared';

export interface PendingLiveAutomationDrafts {
  selectedGroupId: string;
  newGroupName: string;
  newItemText: string;
  bulkPasteText: string;
  pinIndicesDraft: string;
}

export interface FlushPendingDraftsOptions {
  now?: number;
  createGroupId?: () => string;
}

export interface FlushPendingDraftsResult {
  config: LiveAutomationConfig;
  nextSelectedGroupId: string;
  changed: boolean;
  createdGroupId: string | null;
  addedItemCount: number;
  ignoredDuplicateGroupName: boolean;
}

export function parsePositiveIndicesText(raw: string, maxVal?: number): number[] {
  const parts = raw
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<number>();
  const result: number[] = [];
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 1) continue;
    if (maxVal !== undefined && n > maxVal) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    result.push(n);
  }
  return result;
}

export function hasPendingCommentDrafts(
  drafts: Pick<PendingLiveAutomationDrafts, 'newGroupName' | 'newItemText' | 'bulkPasteText'>,
): boolean {
  return Boolean(
    drafts.newGroupName.trim() ||
      drafts.newItemText.trim() ||
      drafts.bulkPasteText.trim(),
  );
}

function isSameNumberList(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function flushPendingDraftsIntoConfig(
  config: LiveAutomationConfig,
  drafts: PendingLiveAutomationDrafts,
  options: FlushPendingDraftsOptions = {},
): FlushPendingDraftsResult {
  const now = options.now ?? Date.now();
  const createGroupId = options.createGroupId ?? (() => generateId('cg'));

  const nextGroups: AutoCommentGroup[] = config.commentGroups.map((group) => ({
    ...group,
    items: [...group.items],
  }));

  const existingSelectedIdx =
    nextGroups.length === 0
      ? -1
      : (() => {
          const matched = nextGroups.findIndex((g) => g.id === drafts.selectedGroupId);
          return matched >= 0 ? matched : 0;
        })();

  const trimmedGroupName = drafts.newGroupName.trim();
  const trimmedSingleItem = drafts.newItemText.trim();
  const bulkLines = drafts.bulkPasteText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const pendingItems: string[] = [
    ...(trimmedSingleItem ? [trimmedSingleItem] : []),
    ...bulkLines,
  ];

  let activeGroupId = config.autoComment.activeGroupId;
  let nextSelectedGroupId =
    existingSelectedIdx >= 0 ? nextGroups[existingSelectedIdx].id : '';
  let createdGroupId: string | null = null;
  let addedItemCount = 0;
  let groupsChanged = false;
  let ignoredDuplicateGroupName = false;

  if (existingSelectedIdx === -1) {
    if (trimmedGroupName || pendingItems.length > 0) {
      const created: AutoCommentGroup = {
        id: createGroupId(),
        name: trimmedGroupName || '默认发评组',
        items: [...pendingItems],
        updatedAt: now,
      };
      nextGroups.push(created);
      createdGroupId = created.id;
      nextSelectedGroupId = created.id;
      addedItemCount = pendingItems.length;
      if (!activeGroupId || !nextGroups.some((g) => g.id === activeGroupId)) {
        activeGroupId = created.id;
      }
      groupsChanged = true;
    }
  } else {
    if (pendingItems.length > 0) {
      const targetGroup = nextGroups[existingSelectedIdx];
      targetGroup.items = [...targetGroup.items, ...pendingItems];
      targetGroup.updatedAt = now;
      addedItemCount = pendingItems.length;
      if (!activeGroupId || !nextGroups.some((g) => g.id === activeGroupId)) {
        activeGroupId = targetGroup.id;
      }
      groupsChanged = true;
    }

    if (trimmedGroupName) {
      const hasDuplicate = nextGroups.some((g) => g.name.trim() === trimmedGroupName);
      if (hasDuplicate) {
        ignoredDuplicateGroupName = true;
      } else {
        const created: AutoCommentGroup = {
          id: createGroupId(),
          name: trimmedGroupName,
          items: [],
          updatedAt: now,
        };
        nextGroups.push(created);
        createdGroupId = created.id;
        nextSelectedGroupId = created.id;
        if (!activeGroupId || !nextGroups.some((g) => g.id === activeGroupId)) {
          activeGroupId = created.id;
        }
        groupsChanged = true;
      }
    }
  }

  const parsedPinIndices = parsePositiveIndicesText(drafts.pinIndicesDraft).sort((a, b) => a - b);
  const pinIndicesChanged = !isSameNumberList(
    parsedPinIndices,
    config.autoComment.autoPinIndices,
  );
  const activeGroupChanged = activeGroupId !== config.autoComment.activeGroupId;
  const changed = groupsChanged || pinIndicesChanged || activeGroupChanged;

  if (!changed) {
    return {
      config,
      nextSelectedGroupId,
      changed: false,
      createdGroupId: null,
      addedItemCount: 0,
      ignoredDuplicateGroupName,
    };
  }

  return {
    config: {
      ...config,
      commentGroups: nextGroups,
      autoComment: {
        ...config.autoComment,
        activeGroupId,
        autoPinIndices: parsedPinIndices,
      },
    },
    nextSelectedGroupId,
    changed: true,
    createdGroupId,
    addedItemCount,
    ignoredDuplicateGroupName,
  };
}
