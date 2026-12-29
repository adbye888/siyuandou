import React, { useEffect, useState } from 'react';
import type {
  AutoExplainActionMode,
  AutoExplainConfig,
  AutoExplainUiSnapshot,
  LiveConsoleProductItem,
} from '@douyin-assistant/shared';

interface AutoExplainPanelProps {
  snap: AutoExplainUiSnapshot | null;
  products: LiveConsoleProductItem[];
  nowTick: number;
  onCommand: (cmd: Record<string, unknown>) => Promise<void> | void;
}

const SCENE_OPEN_STORAGE_KEY = 'jjzl_sp_ae_scene_open_v1';

function readInitialSceneOpen(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SCENE_OPEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export const AutoExplainPanel = React.memo(function AutoExplainPanel({
  snap,
  products,
  nowTick,
  onCommand,
}: AutoExplainPanelProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [sceneOpen, setSceneOpen] = useState<boolean>(readInitialSceneOpen);
  const [alsoSwitch, setAlsoSwitch] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  const [zoomedRef, setZoomedRef] = useState<{
    id: string;
    linkIndex: number;
    source: string;
    dataUrl: string;
  } | null>(null);

  const setSceneOpenPersisted = (next: boolean) => {
    setSceneOpen(next);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SCENE_OPEN_STORAGE_KEY, next ? '1' : '0');
      }
    } catch {
      // ignore storage write errors
    }
  };

  useEffect(() => {
    if (!snap?.proposal || !sceneOpen) {
      setZoomed(false);
      return;
    }
    if (!zoomed) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setZoomed(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomed, snap?.proposal, sceneOpen]);

  useEffect(() => {
    if (!zoomedRef) return;
    const refs = snap?.refsPreview;
    if (!refs || !refs.some((r) => r.id === zoomedRef.id)) {
      setZoomedRef(null);
      return;
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setZoomedRef(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomedRef, snap?.refsPreview]);

  if (!snap) {
    return (
      <div className="sp-ae-slot">
        <button
          type="button"
          className="sp-ae-bar off"
          onClick={() => void onCommand({ action: 'get_snapshot' })}
        >
          <span>讲解调度 · 正在连接中控台页签...</span>
          <span className="sp-muted">刷新 ↻</span>
        </button>
      </div>
    );
  }

  const cfg = snap.config;
  const modeShort =
    cfg.actionMode === 'auto'
      ? '直切'
      : cfg.actionMode === 'manual_only'
        ? '仅提醒'
        : `${cfg.countdownSeconds}s倒计时`;
  const mainLabel = cfg.defaultMainLinkIndex ? `主讲${cfg.defaultMainLinkIndex}号` : '记原款';
  const statusText = snap.verifyingVision
    ? 'AI核对画面中...'
    : snap.task?.phase === 'countdown'
      ? cfg.actionMode === 'manual_only'
        ? `💡 求讲 ${snap.task.targetLinkIndex}号`
        : `⏳ ${Math.max(0, Math.ceil((snap.task.executeAt - nowTick) / 1000))}s 后切 ${snap.task.targetLinkIndex}号`
      : snap.task?.phase === 'holding'
        ? `🎯 ${snap.task.targetLinkIndex}号 · 剩 ${Math.max(0, Math.ceil(((snap.task.expiresAt || nowTick) - nowTick) / 1000))}s`
        : cfg.enabled
          ? `讲解调度 · 开（${modeShort} / ${cfg.holdSeconds}s / ${mainLabel}）`
          : '讲解调度 · 关（点此开启）';

  const updateConfig = (patch: Partial<AutoExplainConfig>) =>
    void onCommand({ action: 'update_config', patch });

  const proposalTopCandidate = snap.proposal?.candidates[0];
  const proposalBadgeLink =
    snap.proposal?.expectedLinkIndex ||
    snap.proposal?.detectedLinkIndex ||
    proposalTopCandidate?.linkIndex;

  return (
    <div className="sp-ae-slot">
      <div className={`sp-ae-bar ${cfg.enabled ? '' : 'off'}`}>
        <button
          type="button"
          className="sp-ae-bar-main"
          onClick={() => setPanelOpen((v) => !v)}
        >
          <span>{statusText}</span>
        </button>
        <div className="sp-ae-bar-actions">
          {snap.proposal && (
            <button
              type="button"
              className={`sp-ae-scene-toggle ${sceneOpen ? 'open' : ''}`}
              title={sceneOpen ? '收起直播间截图识别卡片' : '展开直播间截图识别确认卡片'}
              onClick={(e) => {
                e.stopPropagation();
                setSceneOpenPersisted(!sceneOpen);
              }}
            >
              {sceneOpen
                ? '📸 收起识别 ▴'
                : `📸 ${proposalBadgeLink ? `待确认 ${proposalBadgeLink}号` : '识别待确认'} ▾`}
            </button>
          )}
          <button
            type="button"
            className="sp-ae-panel-toggle sp-muted"
            onClick={() => setPanelOpen((v) => !v)}
          >
            {panelOpen ? '收起 ▴' : `实拍${snap.confirmedRefCount} ▾`}
          </button>
        </div>
      </div>

      {snap.task && (
        <div className={`sp-ae-task ${snap.task.phase === 'countdown' ? 'countdown' : ''}`}>
          {snap.task.phase === 'countdown' ? (
            <>
              <div>
                {cfg.actionMode === 'manual_only'
                  ? `💡 买家「${snap.task.buyerAuthor}」求讲 ${snap.task.targetLinkIndex}号`
                  : `⏳ ${Math.max(0, Math.ceil((snap.task.executeAt - nowTick) / 1000))}s 后自动切 ${snap.task.targetLinkIndex}号 · 应「${snap.task.buyerAuthor}」`}
                {snap.task.pendingNextLinks.length > 0 &&
                  `（随后待画面变动切 ${snap.task.pendingNextLinks.map((n) => `${n}号`).join('/')}）`}
              </div>
              <div className="sp-row">
                <button
                  type="button"
                  className="sp-btn xs success"
                  onClick={() => void onCommand({ action: 'trigger_now' })}
                >
                  立即讲解
                </button>
                <button
                  type="button"
                  className="sp-btn xs danger"
                  onClick={() => void onCommand({ action: 'cancel_task' })}
                >
                  取消
                </button>
              </div>
            </>
          ) : snap.task.phase === 'holding' ? (
            <>
              <div>
                {snap.task.waitingCameraReturn
                  ? `🎯 保持 ${snap.task.targetLinkIndex}号 · 等摄像头移回 ${snap.task.returnLinkIndex ? `${snap.task.returnLinkIndex}号` : '原款'} 再切回`
                  : `🎯 讲解 ${snap.task.targetLinkIndex}号 · ${Math.max(0, Math.ceil(((snap.task.expiresAt || nowTick) - nowTick) / 1000))}s 后${cfg.waitForCameraReturn !== false ? '监听移回' : '切回'}${snap.task.returnLinkIndex ? ` ${snap.task.returnLinkIndex}号` : ''}`}
                {snap.task.pendingNextLinks.length > 0 &&
                  ` · 待画面变动切 ${snap.task.pendingNextLinks.map((n) => `${n}号`).join('/')}`}
              </div>
              <div className="sp-row">
                <button
                  type="button"
                  className="sp-btn xs"
                  onClick={() => void onCommand({ action: 'extend', seconds: 30 })}
                >
                  +30s
                </button>
                <button
                  type="button"
                  className="sp-btn xs primary"
                  onClick={() => void onCommand({ action: 'return_now' })}
                >
                  立即切回
                </button>
                <button
                  type="button"
                  className="sp-btn xs"
                  onClick={() => void onCommand({ action: 'cancel_task' })}
                >
                  取消
                </button>
              </div>
            </>
          ) : (
            <div>🔍 正在结合历史实拍与多模态模型核对画面...</div>
          )}
        </div>
      )}

      {snap.proposal && sceneOpen && (
        <div className="sp-ae-scene">
          <div className="sp-ae-scene-top">
            {snap.proposal.frameDataUrl && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 2,
                  flex: '0 0 auto',
                }}
              >
                <img
                  src={snap.proposal.frameDataUrl}
                  alt="画面变动截帧"
                  title="点击查看大图"
                  className="sp-ae-scene-thumb"
                  onClick={() => setZoomed(true)}
                />
                <span className="sp-muted" style={{ fontSize: 9.5 }}>
                  点图放大
                </span>
              </div>
            )}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="sp-ae-scene-head">
                <strong style={{ fontSize: 11.5 }}>
                  {snap.proposal.kind === 'confirm_danmaku' && snap.proposal.expectedLinkIndex
                    ? `🎯 请确认当前画面是否为 ${snap.proposal.expectedLinkIndex}号（确认即记住此款）`
                    : `画面疑似切换 · 请点选确认 (${
                        snap.proposal.usedSource === 'local'
                          ? '⚡ 本地指纹'
                          : snap.proposal.usedSource === 'hybrid'
                            ? '实拍+多模态'
                            : '多模态 AI'
                      }${snap.proposal.confidence ? ` ${Math.round(snap.proposal.confidence * 100)}%` : ''})`}
                </strong>
                <button
                  type="button"
                  className="sp-btn xs sp-ae-scene-fold"
                  onClick={() => setSceneOpenPersisted(false)}
                >
                  收起 ▴
                </button>
              </div>
              <div className="sp-muted" style={{ fontSize: 10.5 }}>
                {snap.proposal.summary || '点击正确链接，自动保存该截帧为历史比对样本'}
              </div>
              <div className="sp-chips">
                {snap.proposal.candidates.slice(0, 4).map((c) => {
                  const isExpected =
                    snap.proposal?.kind === 'confirm_danmaku' &&
                    c.linkIndex === snap.proposal?.expectedLinkIndex;
                  return (
                    <button
                      key={c.linkIndex}
                      type="button"
                      className={`sp-btn xs ${
                        isExpected
                          ? 'success'
                          : c.linkIndex === snap.proposal?.detectedLinkIndex
                            ? 'amber'
                            : ''
                      }`}
                      title={`${c.title || ''}${c.reason ? `（${c.reason}）` : ''}`}
                      onClick={() =>
                        void onCommand({
                          action: 'confirm_proposal',
                          proposalId: snap.proposal?.id,
                          linkIndex: c.linkIndex,
                          alsoExplain: alsoSwitch,
                        })
                      }
                    >
                      {isExpected
                        ? `✅ 确认就是 ${c.linkIndex}号（存图记住）`
                        : `${c.linkIndex}号${c.priceYuan ? ` ¥${c.priceYuan}` : ''} ${Math.round(c.score * 100)}%`}
                    </button>
                  );
                })}
              </div>
              <div className="sp-row wrap" style={{ gap: 5 }}>
                {products.length > 0 && (
                  <select
                    style={{ flex: 1, minWidth: 105, fontSize: 11 }}
                    value=""
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      if (num > 0) {
                        void onCommand({
                          action: 'confirm_proposal',
                          proposalId: snap.proposal?.id,
                          linkIndex: num,
                          alsoExplain: alsoSwitch,
                        });
                      }
                    }}
                  >
                    <option value="">其他链接…</option>
                    {products.map((prod) => (
                      <option key={prod.linkIndex} value={prod.linkIndex}>
                        {prod.linkIndex}号 ¥{prod.minPriceYuan} {prod.title.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="sp-btn xs"
                  onClick={() =>
                    void onCommand({
                      action: 'dismiss_proposal',
                      proposalId: snap.proposal?.id,
                    })
                  }
                >
                  {snap.proposal.kind === 'confirm_danmaku' ? '还没移过去' : '误报忽略'}
                </button>
              </div>
              <label className="sp-row sp-muted" style={{ fontSize: 10.5 }}>
                <input
                  type="checkbox"
                  checked={alsoSwitch}
                  onChange={(e) => setAlsoSwitch(e.target.checked)}
                />
                点选后同时切讲解并存实拍图
              </label>
            </div>
          </div>
        </div>
      )}

      {panelOpen && (
        <div className="sp-ae-panel">
          <div className="sp-between">
            <label className="sp-row" style={{ fontSize: 11 }}>
              <input
                type="checkbox"
                checked={cfg.enabled}
                onChange={(e) => updateConfig({ enabled: e.target.checked })}
              />
              <span>启用弹幕触发讲解（排小号/主播）</span>
            </label>
            <button
              type="button"
              className="sp-btn xs primary"
              disabled={snap.verifyingVision || !snap.videoReady}
              onClick={() => void onCommand({ action: 'verify_now' })}
            >
              {snap.verifyingVision ? '核对中...' : '立即AI核对画面'}
            </button>
          </div>

          <div className="sp-row" style={{ gap: 6 }}>
            <select
              style={{ flex: 1, fontSize: 11 }}
              value={cfg.actionMode}
              onChange={(e) =>
                updateConfig({ actionMode: e.target.value as AutoExplainActionMode })
              }
            >
              <option value="countdown_5s">弹幕触发 5秒倒计时可取消（默认）</option>
              <option value="auto">弹幕触发 直接自动切讲解</option>
              <option value="manual_only">仅提示 不自动点击讲解</option>
            </select>
            <select
              style={{ flex: 1, fontSize: 11 }}
              value={cfg.defaultMainLinkIndex ?? ''}
              onChange={(e) => {
                const num = Number(e.target.value);
                void onCommand({
                  action: 'set_default_main',
                  linkIndex: num > 0 ? num : null,
                });
              }}
            >
              <option value="">默认主讲：记触发前款</option>
              {products.map((p) => (
                <option key={p.linkIndex} value={p.linkIndex}>
                  主讲：{p.linkIndex}号 ¥{p.minPriceYuan}
                </option>
              ))}
            </select>
          </div>

          <div className="sp-chips" style={{ alignItems: 'center' }}>
            <span className="sp-muted" style={{ fontSize: 10.5 }}>
              停留：
            </span>
            {[30, 60, 90, 120, 180].map((sec) => (
              <button
                key={sec}
                type="button"
                className={`sp-chip ${cfg.holdSeconds === sec ? 'active' : ''}`}
                onClick={() => updateConfig({ holdSeconds: sec })}
              >
                {sec >= 60 ? `${sec / 60}分钟` : `${sec}s`}
              </button>
            ))}
          </div>

          <div className="sp-row wrap" style={{ gap: 8, fontSize: 10.5 }}>
            <label className="sp-row sp-muted">
              <input
                type="checkbox"
                checked={cfg.visionVerifyEnabled}
                onChange={(e) => updateConfig({ visionVerifyEnabled: e.target.checked })}
              />
              多模态二次核对
            </label>
            <label className="sp-row sp-muted">
              <input
                type="checkbox"
                checked={cfg.sceneChangeWatchEnabled}
                onChange={(e) => updateConfig({ sceneChangeWatchEnabled: e.target.checked })}
              />
              画面大变动弹选确认
            </label>
            <label className="sp-row sp-muted">
              <input
                type="checkbox"
                checked={cfg.autoCaptureHistoryRefs}
                onChange={(e) => updateConfig({ autoCaptureHistoryRefs: e.target.checked })}
              />
              自动存图(需完整校验)
            </label>
            <label className="sp-row sp-muted">
              <input
                type="checkbox"
                checked={cfg.localFastMatchEnabled}
                onChange={(e) => updateConfig({ localFastMatchEnabled: e.target.checked })}
              />
              指纹辅助排序
            </label>
            <label className="sp-row sp-muted">
              <input
                type="checkbox"
                checked={cfg.waitForCameraReturn !== false}
                onChange={(e) => updateConfig({ waitForCameraReturn: e.target.checked })}
              />
              等镜头移回再切回
            </label>
          </div>

          <div className="sp-chips" style={{ alignItems: 'center' }}>
            <span className="sp-muted" style={{ fontSize: 10.5 }}>
              变动灵敏度：
            </span>
            {(
              [
                [26, '较敏 26'],
                [38, '大变动 38'],
                [48, '极稳 48'],
              ] as Array<[number, string]>
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                className={`sp-chip ${cfg.sceneChangeThreshold === val ? 'active' : ''}`}
                onClick={() => updateConfig({ sceneChangeThreshold: val })}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="sp-between">
            <span className="sp-muted" style={{ fontSize: 10.5 }}>
              历史实拍：{snap.totalRefCount} 张（确认 {snap.confirmedRefCount} · 覆盖{' '}
              {snap.coveredProductCount}/{products.length || '?'} 款）
              {snap.videoReady ? ' · 画面就绪' : ' · 无画面'}
            </span>
            {snap.totalRefCount > 0 && (
              <button
                type="button"
                className="sp-btn xs danger"
                onClick={() => void onCommand({ action: 'clear_refs' })}
              >
                清空实拍图
              </button>
            )}
          </div>

          {snap.refsPreview && snap.refsPreview.length > 0 && (
            <div className="sp-row wrap" style={{ gap: 6, paddingTop: 2 }}>
              {snap.refsPreview.slice(0, 12).map((ref) => (
                <div
                  key={ref.id}
                  style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}
                >
                  <img
                    src={ref.dataUrl}
                    alt={`${ref.linkIndex}号实拍`}
                    title="点击放大查看或删除"
                    style={{
                      width: 40,
                      height: 58,
                      objectFit: 'cover',
                      borderRadius: 4,
                      border: '1px solid rgba(255,255,255,0.22)',
                      cursor: 'zoom-in',
                    }}
                    onClick={() => setZoomedRef(ref)}
                  />
                  <div className="sp-row" style={{ gap: 2, fontSize: 9.5 }}>
                    <span>{ref.linkIndex}号</span>
                    <button
                      type="button"
                      className="sp-btn xs"
                      style={{ padding: '0 3px', fontSize: 9 }}
                      onClick={() => void onCommand({ action: 'delete_ref', refId: ref.id })}
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {snap.logs.length > 0 && (
            <div className="sp-ae-logs">
              {snap.logs.slice(0, 6).map((lg) => {
                const d = new Date(lg.timestamp);
                const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
                return (
                  <div key={lg.id}>
                    [{t}] {lg.message}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {zoomed && snap.proposal?.frameDataUrl && (
        <div
          className="sp-ae-lightbox"
          onClick={(e) => {
            if (e.target === e.currentTarget) setZoomed(false);
          }}
        >
          <img
            src={snap.proposal.frameDataUrl}
            alt="放大查看当前截帧"
            className="sp-ae-lightbox-img"
          />
          <div className="sp-ae-lightbox-bar">
            {snap.proposal.candidates.slice(0, 4).map((c) => {
              const isExp =
                snap.proposal?.kind === 'confirm_danmaku' &&
                c.linkIndex === snap.proposal?.expectedLinkIndex;
              return (
                <button
                  key={c.linkIndex}
                  type="button"
                  className={`sp-btn xs ${
                    isExp
                      ? 'success'
                      : c.linkIndex === snap.proposal?.detectedLinkIndex
                        ? 'amber'
                        : 'primary'
                  }`}
                  onClick={() => {
                    setZoomed(false);
                    void onCommand({
                      action: 'confirm_proposal',
                      proposalId: snap.proposal?.id,
                      linkIndex: c.linkIndex,
                      alsoExplain: alsoSwitch,
                    });
                  }}
                >
                  {isExp
                    ? `✅ 确认 ${c.linkIndex}号`
                    : `选 ${c.linkIndex}号${c.priceYuan ? ` ¥${c.priceYuan}` : ''}`}
                </button>
              );
            })}
            <button type="button" className="sp-btn xs" onClick={() => setZoomed(false)}>
              关闭大图 (ESC)
            </button>
          </div>
        </div>
      )}

      {zoomedRef && (
        <div
          className="sp-ae-lightbox"
          onClick={(e) => {
            if (e.target === e.currentTarget) setZoomedRef(null);
          }}
        >
          <img src={zoomedRef.dataUrl} alt="放大查看实拍样本" className="sp-ae-lightbox-img" />
          <div className="sp-ae-lightbox-bar">
            <span className="sp-tag q">
              {zoomedRef.linkIndex}号 ({zoomedRef.source})
            </span>
            <button
              type="button"
              className="sp-btn xs danger"
              onClick={() => {
                const id = zoomedRef.id;
                setZoomedRef(null);
                void onCommand({ action: 'delete_ref', refId: id });
              }}
            >
              删除此错图
            </button>
            <button type="button" className="sp-btn xs" onClick={() => setZoomedRef(null)}>
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
