import type {
  AutoExplainActionMode,
  AutoExplainConfig,
  AutoExplainUiSnapshot,
  LiveConsoleProductItem,
} from '@douyin-assistant/shared';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export interface AutoExplainUiHandlers {
  panelOpen: boolean;
  alsoSwitch: boolean;
  onTogglePanel: () => void;
  onChangeAlsoSwitch: (checked: boolean) => void;
  onUpdateConfig?: (patch: Partial<AutoExplainConfig>) => Promise<void> | void;
  onCancelTask?: () => void;
  onTriggerNow?: () => Promise<void> | void;
  onReturnNow?: () => Promise<void> | void;
  onExtend?: (seconds: number) => void;
  onSetDefaultMain?: (linkIndex: number | null) => Promise<void> | void;
  onConfirmProposal?: (
    proposalId: string,
    linkIndex: number,
    alsoExplain: boolean,
  ) => Promise<void> | void;
  onDismissProposal?: (proposalId: string) => void;
  onVerifyNow?: () => Promise<void> | void;
  onClearRefs?: () => Promise<void> | void;
  onDeleteRef?: (refId: string) => Promise<void> | void;
}

export function renderAutoExplainSlotDom(
  container: HTMLDivElement,
  snap: AutoExplainUiSnapshot | null,
  products: LiveConsoleProductItem[],
  handlers: AutoExplainUiHandlers,
): void {
  container.replaceChildren();
  if (!snap) return;

  const cfg = snap.config;
  const now = Date.now();

  // 1. Compact collapsible summary toggle bar
  const bar = el('button', `ae-bar ${cfg.enabled ? '' : 'off'}`) as HTMLButtonElement;
  bar.type = 'button';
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
      ? `⏳ ${Math.max(0, Math.ceil((snap.task.executeAt - now) / 1000))}s 后切 ${snap.task.targetLinkIndex}号`
      : snap.task?.phase === 'holding'
        ? `🎯 ${snap.task.targetLinkIndex}号 · 剩 ${Math.max(0, Math.ceil(((snap.task.expiresAt || now) - now) / 1000))}s`
        : cfg.enabled
          ? `讲解调度 · 开（${modeShort} / ${cfg.holdSeconds}s / ${mainLabel}）`
          : `讲解调度 · 关（点此开启）`;
  bar.append(
    el('span', '', statusText),
    el('span', 'muted', `${handlers.panelOpen ? '收起 ▴' : `实拍${snap.confirmedRefCount} ▾`}`),
  );
  bar.addEventListener('click', handlers.onTogglePanel);
  container.appendChild(bar);

  // 2. Active countdown / holding task banner
  if (snap.task) {
    const t = snap.task;
    const card = el('div', `ae-task-card ${t.phase === 'countdown' ? 'countdown' : ''}`);
    if (t.phase === 'countdown') {
      const rem = Math.max(0, Math.ceil((t.executeAt - now) / 1000));
      const pendingStr =
        t.pendingNextLinks.length > 0
          ? `（随后等画面变动切 ${t.pendingNextLinks.map((n) => `${n}号`).join('/')}）`
          : '';
      card.appendChild(
        el(
          'div',
          '',
          cfg.actionMode === 'manual_only'
            ? `💡 买家「${t.buyerAuthor}」求讲 ${t.targetLinkIndex}号${pendingStr}`
            : `⏳ ${rem}s 后自动切讲解 ${t.targetLinkIndex}号${pendingStr} · 应「${t.buyerAuthor}」`,
        ),
      );
      const actRow = el('div', 'row');
      actRow.style.gap = '5px';
      const nowBtn = el('button', 'btn btn-xs btn-success', '立即讲解') as HTMLButtonElement;
      nowBtn.addEventListener('click', () => void handlers.onTriggerNow?.());
      const cancelBtn = el('button', 'btn btn-xs btn-danger', '取消') as HTMLButtonElement;
      cancelBtn.addEventListener('click', () => handlers.onCancelTask?.());
      actRow.append(nowBtn, cancelBtn);
      card.appendChild(actRow);
    } else if (t.phase === 'holding') {
      const rem = Math.max(0, Math.ceil(((t.expiresAt || now) - now) / 1000));
      const pendingStr =
        t.pendingNextLinks.length > 0
          ? ` · 待画面变动切 ${t.pendingNextLinks.map((n) => `${n}号`).join('/')}`
          : '';
      const backStr = t.returnLinkIndex ? `回 ${t.returnLinkIndex}号` : '结束';
      card.appendChild(
        el(
          'div',
          '',
          t.waitingCameraReturn
            ? `🎯 保持 ${t.targetLinkIndex}号 · 等摄像头移回 ${t.returnLinkIndex ? `${t.returnLinkIndex}号` : '原款'} 再切回${pendingStr}`
            : `🎯 讲解 ${t.targetLinkIndex}号 · ${rem}s 后${cfg.waitForCameraReturn !== false ? `监听移${backStr}` : backStr}${pendingStr}`,
        ),
      );
      const actRow = el('div', 'row');
      actRow.style.gap = '5px';
      const extBtn = el('button', 'btn btn-xs', '+30s') as HTMLButtonElement;
      extBtn.addEventListener('click', () => handlers.onExtend?.(30));
      const backBtn = el('button', 'btn btn-xs btn-primary', '立即切回') as HTMLButtonElement;
      backBtn.addEventListener('click', () => void handlers.onReturnNow?.());
      const cancelBtn = el('button', 'btn btn-xs', '取消') as HTMLButtonElement;
      cancelBtn.addEventListener('click', () => handlers.onCancelTask?.());
      actRow.append(extBtn, backBtn, cancelBtn);
      card.appendChild(actRow);
    } else {
      card.appendChild(el('div', '', '🔍 正在结合历史实拍与多模态模型核对画面...'));
    }
    container.appendChild(card);
  }

  // 3. Scene-change Active Learning confirmation card
  if (snap.proposal) {
    const p = snap.proposal;
    const scCard = el('div', 'ae-scene-card');
    const top = el('div', 'ae-scene-top');
    const thumbWrap = el('div', 'col');
    thumbWrap.style.gap = '2px';
    thumbWrap.style.alignItems = 'center';
    if (p.frameDataUrl) {
      const img = document.createElement('img');
      img.className = 'ae-scene-thumb';
      img.src = p.frameDataUrl;
      img.alt = '画面变动截帧';
      img.title = '点击查看大图';
      img.addEventListener('click', () => {
        const rootNode = container.getRootNode() as ShadowRoot | Document;
        const mountTarget = rootNode instanceof ShadowRoot ? rootNode : document.body;
        mountTarget.querySelectorAll('.ae-lightbox').forEach((n) => n.remove());

        const overlay = el('div', 'ae-lightbox');
        const bigImg = document.createElement('img');
        bigImg.className = 'ae-lightbox-img';
        bigImg.src = p.frameDataUrl;
        bigImg.alt = '放大查看当前截帧';

        const bar = el('div', 'ae-lightbox-bar');
        const closeLb = () => {
          overlay.remove();
          window.removeEventListener('keydown', onEsc);
        };
        const onEsc = (ev: KeyboardEvent) => {
          if (ev.key === 'Escape') closeLb();
        };
        window.addEventListener('keydown', onEsc);
        overlay.addEventListener('click', (ev) => {
          if (ev.target === overlay) closeLb();
        });

        for (const c of p.candidates.slice(0, 4)) {
          const isExp = p.kind === 'confirm_danmaku' && c.linkIndex === p.expectedLinkIndex;
          const b = el(
            'button',
            `btn ${isExp ? 'btn-success' : c.linkIndex === p.detectedLinkIndex ? 'btn-amber' : 'btn-primary'}`,
            isExp
              ? `✅ 确认 ${c.linkIndex}号`
              : `选 ${c.linkIndex}号${c.priceYuan ? ` ¥${c.priceYuan}` : ''}`,
          ) as HTMLButtonElement;
          b.addEventListener('click', () => {
            closeLb();
            void handlers.onConfirmProposal?.(p.id, c.linkIndex, handlers.alsoSwitch);
          });
          bar.appendChild(b);
        }
        const closeBtn = el('button', 'btn', '关闭大图 (ESC)') as HTMLButtonElement;
        closeBtn.addEventListener('click', closeLb);
        bar.appendChild(closeBtn);

        overlay.append(bigImg, bar);
        mountTarget.appendChild(overlay);
      });
      thumbWrap.appendChild(img);
      const hint = el('span', 'muted', '点图放大');
      hint.style.fontSize = '9.5px';
      thumbWrap.appendChild(hint);
      top.appendChild(thumbWrap);
    }
    const right = el('div', 'col');
    right.style.flex = '1';
    right.style.gap = '4px';
    const isDanmakuConfirm = p.kind === 'confirm_danmaku' && Boolean(p.expectedLinkIndex);
    const srcLabel =
      p.usedSource === 'local'
        ? '⚡ 本地指纹'
        : p.usedSource === 'hybrid'
          ? '实拍+多模态'
          : '多模态 AI';
    right.appendChild(
      el(
        'strong',
        '',
        isDanmakuConfirm
          ? `🎯 请确认当前画面是否为 ${p.expectedLinkIndex}号（确认即记住此款）`
          : `画面疑似切换 · 请点选确认 (${srcLabel}${p.confidence ? ` ${Math.round(p.confidence * 100)}%` : ''})`,
      ),
    );
    right.appendChild(el('div', 'muted', p.summary || '点击下方正确链接，自动保存该截图作为历史比对样本'));

    const chipRow = el('div', 'chip-row');
    for (const c of p.candidates.slice(0, 4)) {
      const isExpected = isDanmakuConfirm && c.linkIndex === p.expectedLinkIndex;
      const btn = el(
        'button',
        `btn btn-xs ${isExpected ? 'btn-success' : c.linkIndex === p.detectedLinkIndex ? 'btn-amber' : ''}`,
        isExpected
          ? `✅ 确认就是 ${c.linkIndex}号（存图记住）`
          : `${c.linkIndex}号${c.priceYuan ? ` ¥${c.priceYuan}` : ''} ${Math.round(c.score * 100)}%`,
      ) as HTMLButtonElement;
      btn.title = `${c.title || ''}${c.reason ? `（${c.reason}）` : ''}`;
      btn.addEventListener(
        'click',
        () => void handlers.onConfirmProposal?.(p.id, c.linkIndex, handlers.alsoSwitch),
      );
      chipRow.appendChild(btn);
    }
    right.appendChild(chipRow);

    const optRow = el('div', 'row');
    optRow.style.flexWrap = 'wrap';
    optRow.style.gap = '5px';

    if (products.length > 0) {
      const sel = el('select') as HTMLSelectElement;
      sel.style.flex = '1';
      sel.style.minWidth = '110px';
      sel.style.fontSize = '11px';
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '其他链接…';
      sel.appendChild(placeholder);
      for (const prod of products) {
        const opt = document.createElement('option');
        opt.value = String(prod.linkIndex);
        opt.textContent = `${prod.linkIndex}号 ¥${prod.minPriceYuan} ${prod.title.slice(0, 8)}`;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        const num = Number(sel.value);
        if (num > 0) {
          void handlers.onConfirmProposal?.(p.id, num, handlers.alsoSwitch);
        }
      });
      optRow.appendChild(sel);
    }

    const dismissBtn = el(
      'button',
      'btn btn-xs',
      isDanmakuConfirm ? '还没移过去' : '误报忽略',
    ) as HTMLButtonElement;
    dismissBtn.addEventListener('click', () => handlers.onDismissProposal?.(p.id));
    optRow.appendChild(dismissBtn);
    right.appendChild(optRow);

    const swLbl = el('label', 'check-label');
    const swCb = document.createElement('input');
    swCb.type = 'checkbox';
    swCb.checked = handlers.alsoSwitch;
    swCb.addEventListener('change', () => handlers.onChangeAlsoSwitch(swCb.checked));
    swLbl.append(swCb, document.createTextNode('点选后同时切讲解并存实拍图'));
    right.appendChild(swLbl);

    top.appendChild(right);
    scCard.appendChild(top);
    container.appendChild(scCard);
  }

  // 4. Collapsible Settings & History Log Panel
  if (!handlers.panelOpen) return;

  const panel = el('div', 'ae-panel');
  const toggleRow = el('div', 'row');
  toggleRow.style.justifyContent = 'space-between';
  const enableLbl = el('label', 'check-label');
  const enableCb = document.createElement('input');
  enableCb.type = 'checkbox';
  enableCb.checked = cfg.enabled;
  enableCb.addEventListener('change', () => void handlers.onUpdateConfig?.({ enabled: enableCb.checked }));
  enableLbl.append(enableCb, document.createTextNode('启用弹幕触发讲解（排除小号/主播）'));
  const verifyNowBtn = el(
    'button',
    'btn btn-xs btn-primary',
    snap.verifyingVision ? '核对中...' : '立即AI核对画面',
  ) as HTMLButtonElement;
  verifyNowBtn.disabled = snap.verifyingVision || !snap.videoReady;
  verifyNowBtn.addEventListener('click', () => void handlers.onVerifyNow?.());
  toggleRow.append(enableLbl, verifyNowBtn);
  panel.appendChild(toggleRow);

  const modeRow = el('div', 'row');
  modeRow.style.gap = '6px';
  const modeSel = el('select') as HTMLSelectElement;
  modeSel.style.flex = '1';
  const modes: Array<[AutoExplainActionMode, string]> = [
    ['countdown_5s', '弹幕触发 5秒倒计时可取消（默认）'],
    ['auto', '弹幕触发 直接自动切讲解'],
    ['manual_only', '仅提示 不自动点击讲解'],
  ];
  for (const [val, lbl] of modes) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = lbl;
    if (cfg.actionMode === val) opt.selected = true;
    modeSel.appendChild(opt);
  }
  modeSel.addEventListener('change', () =>
    void handlers.onUpdateConfig?.({ actionMode: modeSel.value as AutoExplainActionMode }),
  );

  const defSel = el('select') as HTMLSelectElement;
  defSel.style.flex = '1';
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = '默认主讲：记触发前款';
  defSel.appendChild(autoOpt);
  for (const p of products) {
    const opt = document.createElement('option');
    opt.value = String(p.linkIndex);
    opt.textContent = `主讲：${p.linkIndex}号 ¥${p.minPriceYuan}`;
    if (cfg.defaultMainLinkIndex === p.linkIndex) opt.selected = true;
    defSel.appendChild(opt);
  }
  defSel.addEventListener('change', () => {
    const num = Number(defSel.value);
    void handlers.onSetDefaultMain?.(num > 0 ? num : null);
  });
  modeRow.append(modeSel, defSel);
  panel.appendChild(modeRow);

  const holdRow = el('div', 'chip-row');
  holdRow.appendChild(el('span', 'muted', '讲解停留：'));
  for (const sec of [30, 60, 90, 120, 180]) {
    const chip = el(
      'button',
      `chip ${cfg.holdSeconds === sec ? 'active' : ''}`,
      sec >= 60 ? `${sec / 60}分钟` : `${sec}s`,
    ) as HTMLButtonElement;
    chip.type = 'button';
    chip.addEventListener('click', () => void handlers.onUpdateConfig?.({ holdSeconds: sec }));
    holdRow.appendChild(chip);
  }
  panel.appendChild(holdRow);

  const checksRow = el('div', 'row');
  checksRow.style.flexWrap = 'wrap';
  checksRow.style.gap = '7px';
  const mkCheck = (label: string, checked: boolean, onChange: (v: boolean) => void) => {
    const lbl = el('label', 'check-label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => onChange(cb.checked));
    lbl.append(cb, document.createTextNode(label));
    return lbl;
  };
  checksRow.append(
    mkCheck('多模态二次核对', cfg.visionVerifyEnabled, (v) =>
      void handlers.onUpdateConfig?.({ visionVerifyEnabled: v }),
    ),
    mkCheck('画面大变动弹选确认', cfg.sceneChangeWatchEnabled, (v) =>
      void handlers.onUpdateConfig?.({ sceneChangeWatchEnabled: v }),
    ),
    mkCheck('自动存图(需完整校验)', cfg.autoCaptureHistoryRefs, (v) =>
      void handlers.onUpdateConfig?.({ autoCaptureHistoryRefs: v }),
    ),
    mkCheck('指纹辅助排序', cfg.localFastMatchEnabled, (v) =>
      void handlers.onUpdateConfig?.({ localFastMatchEnabled: v }),
    ),
    mkCheck('等镜头移回再切回', cfg.waitForCameraReturn !== false, (v) =>
      void handlers.onUpdateConfig?.({ waitForCameraReturn: v }),
    ),
  );
  panel.appendChild(checksRow);

  const sensRow = el('div', 'chip-row');
  sensRow.appendChild(el('span', 'muted', '变动灵敏度：'));
  for (const [val, lbl] of [
    [26, '较敏 26'],
    [38, '大变动 38'],
    [48, '极稳 48'],
  ] as Array<[number, string]>) {
    const chip = el(
      'button',
      `chip ${cfg.sceneChangeThreshold === val ? 'active' : ''}`,
      lbl,
    ) as HTMLButtonElement;
    chip.type = 'button';
    chip.addEventListener('click', () =>
      void handlers.onUpdateConfig?.({ sceneChangeThreshold: val }),
    );
    sensRow.appendChild(chip);
  }
  panel.appendChild(sensRow);

  const statsRow = el('div', 'row');
  statsRow.style.justifyContent = 'space-between';
  statsRow.append(
    el(
      'span',
      'muted',
      `历史实拍：${snap.totalRefCount} 张（确认 ${snap.confirmedRefCount} · 覆盖 ${snap.coveredProductCount}/${products.length || '?'} 款）${snap.videoReady ? ' · 画面就绪' : ' · 无画面'}`,
    ),
  );
  if (snap.totalRefCount > 0) {
    const clrBtn = el('button', 'btn btn-xs btn-danger', '清空实拍图') as HTMLButtonElement;
    clrBtn.addEventListener('click', () => void handlers.onClearRefs?.());
    statsRow.append(clrBtn);
  }
  panel.appendChild(statsRow);

  if (snap.refsPreview && snap.refsPreview.length > 0) {
    const strip = el('div', 'row');
    strip.style.flexWrap = 'wrap';
    strip.style.gap = '6px';
    strip.style.paddingTop = '4px';
    for (const ref of snap.refsPreview.slice(0, 12)) {
      const box = el('div', 'col');
      box.style.alignItems = 'center';
      box.style.gap = '2px';
      box.style.position = 'relative';
      const img = document.createElement('img');
      img.src = ref.dataUrl;
      img.alt = `${ref.linkIndex}号实拍`;
      img.style.width = '40px';
      img.style.height = '58px';
      img.style.objectFit = 'cover';
      img.style.borderRadius = '4px';
      img.style.border = '1px solid rgba(255,255,255,0.22)';
      img.style.cursor = 'zoom-in';
      img.addEventListener('click', () => {
        const rootNode = container.getRootNode() as ShadowRoot | Document;
        const mountTarget = rootNode instanceof ShadowRoot ? rootNode : document.body;
        mountTarget.querySelectorAll('.ae-lightbox').forEach((n) => n.remove());
        const overlay = el('div', 'ae-lightbox');
        const bigImg = document.createElement('img');
        bigImg.className = 'ae-lightbox-img';
        bigImg.src = ref.dataUrl;
        const bar = el('div', 'ae-lightbox-bar');
        const closeLb = () => {
          overlay.remove();
          window.removeEventListener('keydown', onEsc);
        };
        const onEsc = (ev: KeyboardEvent) => {
          if (ev.key === 'Escape') closeLb();
        };
        window.addEventListener('keydown', onEsc);
        overlay.addEventListener('click', (ev) => {
          if (ev.target === overlay) closeLb();
        });
        const delBtn = el('button', 'btn btn-danger', `删除此 ${ref.linkIndex}号 错图`) as HTMLButtonElement;
        delBtn.addEventListener('click', () => {
          closeLb();
          void handlers.onDeleteRef?.(ref.id);
        });
        const closeBtn = el('button', 'btn', '关闭 (ESC)') as HTMLButtonElement;
        closeBtn.addEventListener('click', closeLb);
        bar.append(el('span', 'tag q', `${ref.linkIndex}号 (${ref.source})`), delBtn, closeBtn);
        overlay.append(bigImg, bar);
        mountTarget.appendChild(overlay);
      });
      const meta = el('div', 'row');
      meta.style.gap = '2px';
      meta.style.fontSize = '9.5px';
      const delMini = el('button', 'btn btn-xs', '×') as HTMLButtonElement;
      delMini.style.padding = '0 4px';
      delMini.title = '删除此张参考图';
      delMini.addEventListener('click', () => void handlers.onDeleteRef?.(ref.id));
      meta.append(el('span', '', `${ref.linkIndex}号`), delMini);
      box.append(img, meta);
      strip.appendChild(box);
    }
    panel.appendChild(strip);
  }

  if (snap.logs.length > 0) {
    const logList = el('div', 'ae-log-list');
    for (const lg of snap.logs.slice(0, 6)) {
      const d = new Date(lg.timestamp);
      const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      logList.appendChild(el('div', '', `[${t}] ${lg.message}`));
    }
    panel.appendChild(logList);
  }

  container.appendChild(panel);
}
