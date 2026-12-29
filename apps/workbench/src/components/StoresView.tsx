import React, { useMemo, useState } from 'react';
import {
  applyStoreToState,
  createStoreProfile,
  matchStoreForRoom,
  type AssistantStateBundle,
  type RoomStatus,
  type StoreProfile,
} from '@douyin-assistant/shared';

interface StoresViewProps {
  state: AssistantStateBundle;
  roomStatus: RoomStatus;
  onSaveState: (next: AssistantStateBundle) => Promise<AssistantStateBundle | null | void>;
  onSwitchStore: (storeId: string) => Promise<void>;
  onBindCurrentRoom: (storeId: string, bindBy?: 'roomId' | 'title' | 'both') => Promise<void>;
  onOpenLibrary: () => void;
  onNotify: (msg: string, err?: boolean) => void;
}

function splitTokens(raw: string): string[] {
  return raw
    .split(/[|,\n，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function StoresView({
  state,
  roomStatus,
  onSaveState,
  onSwitchStore,
  onBindCurrentRoom,
  onOpenLibrary,
  onNotify,
}: StoresViewProps) {
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [roomIdsInput, setRoomIdsInput] = useState('');
  const [titleKwInput, setTitleKwInput] = useState('');
  const [urlPatInput, setUrlPatInput] = useState('');
  const [initMode, setInitMode] = useState<'clone' | 'blank'>('clone');

  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    notes: string;
    isDefault: boolean;
    roomIdsStr: string;
    titleKwStr: string;
    urlPatStr: string;
  } | null>(null);

  const stores = state.stores || [];
  const activeStore = stores.find((s) => s.id === state.activeStoreId) || stores[0];
  const matchedInfo = useMemo(
    () => (roomStatus.connected ? matchStoreForRoom(stores, roomStatus) : null),
    [stores, roomStatus],
  );

  const handleCreateStore = async (switchAfter: boolean) => {
    const cleanName = name.trim();
    if (!cleanName) {
      onNotify('请先输入店铺名称', true);
      return;
    }
    const created = createStoreProfile({
      name: cleanName,
      notes,
      matchRules: {
        roomIds: splitTokens(roomIdsInput),
        titleKeywords: splitTokens(titleKwInput),
        urlPatterns: splitTokens(urlPatInput),
      },
      cloneFrom: initMode === 'clone' ? state : undefined,
    });
    const nextState: AssistantStateBundle = {
      ...state,
      stores: [created, ...stores],
    };
    const finalState = switchAfter ? applyStoreToState(nextState, created.id) : nextState;
    const saved = await onSaveState(finalState);
    if (saved === null) return;
    setName('');
    setNotes('');
    setRoomIdsInput('');
    setTitleKwInput('');
    setUrlPatInput('');
    onNotify(switchAfter ? `已创建并切换到「${created.name}」` : `已创建店铺「${created.name}」`);
  };

  const handleCloneStore = async (source: StoreProfile) => {
    const cloned = createStoreProfile({
      name: `${source.name}（副本）`,
      notes: source.notes,
      cloneFrom: source,
    });
    const saved = await onSaveState({ ...state, stores: [cloned, ...stores] });
    if (saved !== null) {
      onNotify(`已复制创建「${cloned.name}」`);
    }
  };

  return (
    <div className="page-scroll">
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div className="row wrap">
            <strong>多店铺直播间配置隔离 & 自动识别切换</strong>
            <span className="tag q">共 {stores.length} 家店铺</span>
            <span className="tag ok">当前使用：{activeStore?.name || '默认店铺'}</span>
          </div>
          <label className="row">
            <input
              type="checkbox"
              checked={state.autoSwitchStoreByRoom !== false}
              onChange={(e) =>
                void onSaveState({ ...state, autoSwitchStoreByRoom: e.target.checked })
              }
            />
            <strong>进入直播间自动识别并切换对应店铺（房间号 → 标题关键词 → URL）</strong>
          </label>
        </div>

        <div className="metrics-strip">
          <span className="metric-pill">
            当前直播间状态：
            <strong>{roomStatus.connected ? '已连接' : '未连接'}</strong>
          </span>
          <span className="metric-pill">
            房间号：<strong>{roomStatus.roomId || '-'}</strong>
          </span>
          <span className="metric-pill">
            直播间标题：<strong>{roomStatus.roomTitle || '-'}</strong>
          </span>
          <span className="metric-pill">
            自动匹配结果：
            <strong>
              {matchedInfo
                ? `${matchedInfo.store.name} (${matchedInfo.matchedBy})`
                : '暂未匹配规则'}
            </strong>
          </span>
          {activeStore && roomStatus.connected && (
            <button
              className="btn primary"
              onClick={() => void onBindCurrentRoom(activeStore.id, 'both')}
            >
              一键绑定当前直播间到「{activeStore.name}」
            </button>
          )}
          <button className="btn success" onClick={onOpenLibrary}>
            编辑当前店话术库
          </button>
        </div>
      </div>

      <div className="card">
        <strong>新增店铺方案（每家店独立保存 FAQ、商品参数、资料库、暖场话术、屏蔽词、AI 提示词与防断流设置；全局 API Key 共享）</strong>
        <div className="row wrap">
          <input
            className="input"
            style={{ width: 220 }}
            placeholder="店铺名称（如：2号实木客厅店）"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="店铺备注（主营类目/主播风格等）"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <select
            className="select"
            style={{ width: 230 }}
            value={initMode}
            onChange={(e) => setInitMode(e.target.value as 'clone' | 'blank')}
          >
            <option value="clone">复制当前店铺话术/知识/屏蔽配置</option>
            <option value="blank">从空白店铺创建</option>
          </select>
        </div>

        <div className="grid-3" style={{ flex: 'none' }}>
          <div>
            <div className="between" style={{ marginBottom: 4 }}>
              <span className="muted">匹配房间号（逗号或|分隔）</span>
              {roomStatus.roomId && (
                <button
                  type="button"
                  className="chip"
                  onClick={() =>
                    setRoomIdsInput((prev) =>
                      prev ? `${prev}, ${roomStatus.roomId}` : roomStatus.roomId,
                    )
                  }
                >
                  填入当前房间号
                </button>
              )}
            </div>
            <input
              className="input"
              placeholder="如：475829103847"
              value={roomIdsInput}
              onChange={(e) => setRoomIdsInput(e.target.value)}
            />
          </div>

          <div>
            <div className="between" style={{ marginBottom: 4 }}>
              <span className="muted">匹配直播间标题关键词（不区分大小写）</span>
              {roomStatus.roomTitle && (
                <button
                  type="button"
                  className="chip"
                  onClick={() =>
                    setTitleKwInput((prev) =>
                      prev ? `${prev}, ${roomStatus.roomTitle}` : roomStatus.roomTitle,
                    )
                  }
                >
                  填入当前标题
                </button>
              )}
            </div>
            <input
              className="input"
              placeholder="如：蕉舍严选, 轻奢衣帽架"
              value={titleKwInput}
              onChange={(e) => setTitleKwInput(e.target.value)}
            />
          </div>

          <div>
            <div className="muted" style={{ marginBottom: 4 }}>
              匹配 URL 特征关键词（可选）
            </div>
            <input
              className="input"
              placeholder="如：shop=second"
              value={urlPatInput}
              onChange={(e) => setUrlPatInput(e.target.value)}
            />
          </div>
        </div>

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={() => void handleCreateStore(false)}>
            仅新建店铺
          </button>
          <button className="btn primary" onClick={() => void handleCreateStore(true)}>
            新建并立即切换
          </button>
        </div>
      </div>

      {stores.map((s) => {
        const isActive = s.id === state.activeStoreId;
        if (editing?.id === s.id) {
          return (
            <div key={s.id} className="inline-edit-panel">
              <div className="between">
                <strong>正在编辑店铺：{s.name}</strong>
                <div className="row">
                  <button
                    className="btn primary"
                    onClick={() => {
                      const nextStores = stores.map((item) => {
                        if (item.id === s.id) {
                          return {
                            ...item,
                            name: editing.name.trim() || item.name,
                            notes: editing.notes.trim(),
                            isDefault: editing.isDefault,
                            matchRules: {
                              roomIds: splitTokens(editing.roomIdsStr),
                              titleKeywords: splitTokens(editing.titleKwStr),
                              urlPatterns: splitTokens(editing.urlPatStr),
                            },
                          };
                        }
                        return editing.isDefault ? { ...item, isDefault: false } : item;
                      });
                      setEditing(null);
                      void onSaveState({ ...state, stores: nextStores });
                      onNotify('店铺信息与匹配规则已更新');
                    }}
                  >
                    保存规则
                  </button>
                  <button className="btn" onClick={() => setEditing(null)}>
                    取消
                  </button>
                </div>
              </div>
              <div className="row wrap">
                <input
                  className="input"
                  style={{ width: 220 }}
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="店铺名称"
                />
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={editing.notes}
                  onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  placeholder="备注"
                />
                <label className="row">
                  <input
                    type="checkbox"
                    checked={editing.isDefault}
                    onChange={(e) => setEditing({ ...editing, isDefault: e.target.checked })}
                  />
                  设为默认兜底店铺
                </label>
              </div>
              <div className="grid-3" style={{ flex: 'none' }}>
                <input
                  className="input"
                  value={editing.roomIdsStr}
                  onChange={(e) => setEditing({ ...editing, roomIdsStr: e.target.value })}
                  placeholder="房间号（逗号或|分隔）"
                />
                <input
                  className="input"
                  value={editing.titleKwStr}
                  onChange={(e) => setEditing({ ...editing, titleKwStr: e.target.value })}
                  placeholder="标题关键词（逗号或|分隔）"
                />
                <input
                  className="input"
                  value={editing.urlPatStr}
                  onChange={(e) => setEditing({ ...editing, urlPatStr: e.target.value })}
                  placeholder="URL 特征（逗号或|分隔）"
                />
              </div>
            </div>
          );
        }

        const displayFaqs = isActive ? state.faqs.length : s.faqs.length;
        const displayProds = isActive ? state.products.length : s.products.length;
        const displayDocs = isActive
          ? (state.knowledgeDocs || []).length
          : (s.knowledgeDocs || []).length;
        const displayWarmups = isActive ? state.warmups.length : s.warmups.length;
        const displayBlocks = isActive
          ? (state.filterConfig.blockRules || []).length
          : (s.filterConfig.blockRules || []).length;

        return (
          <div
            key={s.id}
            className="card"
            style={isActive ? { borderColor: 'rgba(34, 197, 94, 0.5)' } : undefined}
          >
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <div className="row wrap">
                <strong>{s.name}</strong>
                {isActive && <span className="tag ok">当前激活</span>}
                {s.isDefault && <span className="tag amber">默认兜底</span>}
                <span className="tag">
                  FAQ {displayFaqs} · 商品 {displayProds} · 知识库 {displayDocs} · 暖场{' '}
                  {displayWarmups} · 屏蔽规则 {displayBlocks}
                </span>
              </div>
              <div className="row wrap">
                {!isActive && (
                  <button className="btn success" onClick={() => void onSwitchStore(s.id)}>
                    切换到此店
                  </button>
                )}
                <button
                  className="btn primary"
                  onClick={async () => {
                    if (!isActive) await onSwitchStore(s.id);
                    onOpenLibrary();
                  }}
                >
                  {isActive ? '编辑话术库' : '切到并编辑话术'}
                </button>
                {roomStatus.connected && (
                  <button
                    className="btn primary"
                    onClick={() => void onBindCurrentRoom(s.id, 'both')}
                  >
                    绑定当前房
                  </button>
                )}
                <button
                  className="btn"
                  onClick={() =>
                    setEditing({
                      id: s.id,
                      name: s.name,
                      notes: s.notes || '',
                      isDefault: Boolean(s.isDefault),
                      roomIdsStr: (s.matchRules.roomIds || []).join(', '),
                      titleKwStr: (s.matchRules.titleKeywords || []).join(', '),
                      urlPatStr: (s.matchRules.urlPatterns || []).join(', '),
                    })
                  }
                >
                  编辑规则
                </button>
                <button className="btn" onClick={() => void handleCloneStore(s)}>
                  复制为新店
                </button>
                <button
                  className="btn danger"
                  disabled={stores.length <= 1}
                  onClick={() => {
                    if (stores.length <= 1) return;
                    const remaining = stores.filter((x) => x.id !== s.id);
                    const nextBase: AssistantStateBundle = { ...state, stores: remaining };
                    const finalState = isActive
                      ? applyStoreToState(nextBase, remaining[0].id)
                      : nextBase;
                    void onSaveState(finalState);
                    onNotify(`已删除店铺「${s.name}」`);
                  }}
                >
                  删除
                </button>
              </div>
            </div>
            {s.notes && <div className="muted">备注：{s.notes}</div>}
            <div className="row wrap muted">
              <span>房间号：{s.matchRules.roomIds.join(' | ') || '未设置'}</span>
              <span>标题关键词：{s.matchRules.titleKeywords.join(' | ') || '未设置'}</span>
              <span>URL 规则：{s.matchRules.urlPatterns.join(' | ') || '未设置'}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
