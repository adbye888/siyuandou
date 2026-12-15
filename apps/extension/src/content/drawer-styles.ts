export const DRAWER_CSS = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #eef2f7;
  z-index: 2147483000;
}

* {
  box-sizing: border-box;
}

.pill-toggle {
  position: fixed;
  right: 16px;
  bottom: 92px;
  display: flex;
  align-items: center;
  gap: 8px;
  background: #161a26;
  color: #eef2f7;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 999px;
  padding: 8px 14px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  z-index: 2147483000;
}

.pill-toggle:hover {
  background: #1c2231;
}

.pill-badge {
  background: #2563eb;
  color: #fff;
  border-radius: 999px;
  padding: 1px 7px;
  font-size: 11px;
  font-weight: 700;
}

.pill-idle {
  border-radius: 999px;
  padding: 1px 7px;
  font-size: 11px;
  background: rgba(217, 119, 6, 0.22);
  color: #fde68a;
}

.drawer {
  position: fixed;
  top: 56px;
  right: 12px;
  bottom: 16px;
  width: 358px;
  max-width: calc(100vw - 24px);
  background: #090b10;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 14px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.72);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 2147483000;
}

.hidden {
  display: none !important;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 9px 12px;
  background: #10131c;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.header-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #64748b;
  display: inline-block;
}

.dot.ok {
  background: #22c55e;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.role-bar {
  padding: 8px 10px;
  background: #10131c;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.role-switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 3px;
  background: #090b10;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 9px;
  gap: 3px;
}

.role-btn {
  border: none;
  background: transparent;
  color: #8b95a8;
  font-size: 12px;
  font-weight: 600;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.role-btn.admin-active {
  background: #2563eb;
  color: #fff;
}

.role-btn.warmup-active {
  background: #d97706;
  color: #fff;
}

.subnav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px 12px;
  background: #10131c;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 12px;
}

.btn {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
  color: #eef2f7;
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  line-height: 1.3;
}

.btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background: #2563eb;
  border-color: #3b82f6;
  color: #fff;
}

.btn-success {
  background: #16a34a;
  border-color: #22c55e;
  color: #fff;
}

.btn-amber {
  background: #d97706;
  border-color: #f59e0b;
  color: #fff;
}

.btn-danger {
  background: rgba(220, 38, 38, 0.22);
  border-color: rgba(239, 68, 68, 0.5);
  color: #fecaca;
}

.toast {
  margin: 6px 10px 0;
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 11px;
  background: rgba(22, 163, 74, 0.18);
  border: 1px solid rgba(34, 197, 94, 0.45);
  color: #bbf7d0;
}

.toast.err {
  background: rgba(220, 38, 38, 0.18);
  border-color: rgba(239, 68, 68, 0.45);
  color: #fecaca;
}

.body {
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dock-footer {
  padding: 9px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  background: #10131c;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  background: #10131c;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  font-size: 11px;
}

.check-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: #cbd5e1;
  font-size: 11px;
}

.card {
  background: #161a26;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.card.question {
  border-color: rgba(59, 130, 246, 0.45);
}

.card.amber {
  background: rgba(217, 119, 6, 0.15);
  border-color: rgba(245, 158, 11, 0.45);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: #8b95a8;
}

.author {
  font-weight: 600;
  color: #eef2f7;
}

.tag {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 10px;
  background: rgba(255, 255, 255, 0.07);
  color: #cbd5e1;
}

.tag.q {
  background: rgba(37, 99, 235, 0.25);
  color: #93c5fd;
}

.tag.ok {
  background: rgba(22, 163, 74, 0.22);
  color: #86efac;
}

.tag.amber {
  background: rgba(217, 119, 6, 0.25);
  color: #fde68a;
}

.comment-text {
  font-size: 13px;
  line-height: 1.45;
  color: #f8fafc;
  word-break: break-word;
}

.ctx-mini {
  font-size: 11px;
  color: #94a3b8;
  padding: 4px 7px;
  border-left: 2px solid #3b82f6;
  background: rgba(255, 255, 255, 0.03);
  border-radius: 4px;
}

.reply-pill {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 7px;
  padding: 6px 8px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.progress-track {
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #3b82f6, #f59e0b);
  transition: width 0.35s ease;
}

textarea, input[type="text"], input[type="password"], input[type="number"], select {
  width: 100%;
  background: #090b10;
  color: #eef2f7;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
  font-family: inherit;
}

textarea {
  resize: vertical;
  min-height: 46px;
}

.row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.col {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.section-title {
  font-size: 12px;
  font-weight: 700;
  color: #93c5fd;
}

.muted {
  font-size: 11px;
  color: #8b95a8;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.stat-cell {
  background: #090b10;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 6px;
  text-align: center;
}

.stat-num {
  font-size: 16px;
  font-weight: 700;
  color: #60a5fa;
}

pre.diag {
  background: #05070b;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  padding: 8px;
  font-size: 11px;
  color: #cbd5e1;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 150px;
  overflow-y: auto;
  margin: 0;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.chip {
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.04);
  color: #eef2f7;
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 10.5px;
  cursor: pointer;
}

.chip.active {
  background: rgba(37, 99, 235, 0.28);
  border-color: #3b82f6;
  color: #93c5fd;
  font-weight: 600;
}

.chip.amber.active {
  background: rgba(217, 119, 6, 0.28);
  border-color: #f59e0b;
  color: #fde68a;
}

.remote-notice-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483600;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(3, 6, 12, 0.76);
  backdrop-filter: blur(4px);
  padding: 24px;
}

.remote-notice-overlay.fullscreen_danmaku {
  background:
    radial-gradient(circle at 50% 18%, rgba(245, 158, 11, 0.24), transparent 42%),
    rgba(3, 6, 12, 0.88);
  pointer-events: none;
}

.remote-danmaku-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.remote-danmaku-item {
  position: absolute;
  top: calc(6% + var(--lane) * 14%);
  left: 100%;
  white-space: nowrap;
  font-size: clamp(24px, 3.2vw, 52px);
  font-weight: 900;
  letter-spacing: 0;
  color: #fde68a;
  text-shadow: 0 3px 0 rgba(0, 0, 0, 0.65), 0 0 22px rgba(245, 158, 11, 0.85);
  animation: remote-notice-flow var(--duration) linear var(--delay) infinite;
}

.remote-notice-card {
  position: relative;
  width: min(620px, calc(100vw - 48px));
  border: 2px solid rgba(245, 158, 11, 0.78);
  border-radius: 14px;
  padding: 22px;
  background: #111521;
  color: #f8fafc;
  box-shadow: 0 0 0 8px rgba(245, 158, 11, 0.12), 0 28px 90px rgba(0, 0, 0, 0.82);
  display: flex;
  flex-direction: column;
  gap: 14px;
  pointer-events: auto;
}

.fullscreen_danmaku .remote-notice-card {
  width: min(760px, calc(100vw - 64px));
  padding: 30px;
}

.remote-notice-top,
.remote-notice-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.remote-notice-badge {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.25);
  color: #bfdbfe;
  font-size: 12px;
  font-weight: 700;
}

.remote-notice-badge.warning {
  background: rgba(245, 158, 11, 0.25);
  color: #fde68a;
}

.remote-notice-from {
  color: #cbd5e1;
  font-size: 12px;
}

.remote-notice-message {
  font-size: clamp(20px, 2.2vw, 30px);
  font-weight: 800;
  line-height: 1.55;
  word-break: break-word;
}

.remote-notice-footer .btn {
  padding: 8px 16px;
  font-size: 13px;
  font-weight: 700;
}

@keyframes remote-notice-flow {
  from {
    transform: translateX(0);
  }
  to {
    transform: translateX(calc(-100vw - 100%));
  }
}
`;
