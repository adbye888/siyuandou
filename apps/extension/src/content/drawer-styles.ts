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

.pill-update {
  border-radius: 999px;
  padding: 1px 7px;
  font-size: 11px;
  font-weight: 700;
  background: #ef4444;
  color: #fff;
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
  transition: width 0.18s ease;
}

.drawer.compact {
  width: 316px;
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
  grid-template-columns: repeat(3, 1fr);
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

.role-btn.dual-active {
  background: #15803d;
  color: #f0fdf4;
}

.mode-gate-overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  padding: 16px;
  background: #090d13;
  display: flex;
  align-items: center;
  overflow-y: auto;
}

.mode-gate-card {
  width: 100%;
  padding: 16px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: #111923;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mode-gate-choice {
  width: 100%;
  padding: 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.035);
  color: #f1f5f9;
  display: flex;
  flex-direction: column;
  gap: 3px;
  text-align: left;
  cursor: pointer;
}

.mode-gate-choice:hover {
  background: rgba(255, 255, 255, 0.075);
}

.mode-gate-choice strong {
  font-size: 12px;
}

.mode-gate-choice span {
  color: #8b95a8;
  font-size: 10.5px;
}

.mode-gate-choice.admin {
  border-left: 3px solid #3b82f6;
}

.mode-gate-choice.warmup {
  border-left: 3px solid #f59e0b;
}

.mode-gate-choice.dual {
  border-left: 3px solid #22c55e;
}

.mode-pane {
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 9px;
  overflow: hidden;
}

.mode-pane + .mode-pane {
  margin-top: 10px;
}

.mode-pane-body {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mode-pane-heading {
  padding: 8px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(37, 99, 235, 0.12);
  color: #93c5fd;
  font-size: 11.5px;
  font-weight: 700;
}

.mode-pane-heading.warmup {
  background: rgba(217, 119, 6, 0.12);
  color: #fde68a;
}

.dual-dock {
  border-top: 1px solid rgba(255, 255, 255, 0.08);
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

.update-notice-slot {
  padding: 7px 10px;
  background: #10131c;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.update-banner {
  padding: 8px 9px;
  border: 1px solid rgba(79, 140, 255, 0.38);
  border-left: 3px solid #4f8cff;
  border-radius: 7px;
  background: rgba(37, 99, 235, 0.11);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.update-banner-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.update-banner-copy strong {
  color: #dbeafe;
  font-size: 11.5px;
}

.update-banner-copy span {
  color: #8b95a8;
  font-size: 10px;
  line-height: 1.4;
}

.update-banner .btn {
  flex: 0 0 auto;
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
  font-size: 15.5px;
  line-height: 1.55;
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
  top: 12px;
  right: 16px;
  z-index: 2147483600;
  width: min(420px, calc(100vw - 32px));
  display: block;
  background: transparent;
  padding: 0;
  pointer-events: none;
}

.remote-notice-overlay.fullscreen_danmaku {
  top: 0;
  right: 0;
  left: 0;
  width: auto;
}

.remote-danmaku-layer {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 42px;
  overflow: hidden;
  background: rgba(9, 14, 21, 0.92);
  border-bottom: 1px solid rgba(245, 158, 11, 0.42);
  pointer-events: none;
}

.remote-danmaku-item {
  position: absolute;
  top: 8px;
  left: 100%;
  white-space: nowrap;
  font-size: 22px;
  font-weight: 800;
  letter-spacing: 0;
  color: #fde68a;
  animation: remote-notice-flow var(--duration) linear var(--delay) infinite;
}

.remote-notice-card {
  position: relative;
  width: 100%;
  max-height: min(300px, calc(100vh - 72px));
  margin-left: auto;
  border: 1px solid rgba(245, 158, 11, 0.55);
  border-left: 4px solid #f59e0b;
  border-radius: 10px;
  padding: 13px 14px;
  background: #111923;
  color: #f8fafc;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.42);
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow-y: auto;
  pointer-events: auto;
}

.fullscreen_danmaku .remote-notice-card {
  width: min(420px, calc(100vw - 32px));
  margin: 52px 16px 0 auto;
  padding: 13px 14px;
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
  font-size: 15px;
  font-weight: 700;
  line-height: 1.55;
  word-break: break-word;
}

.remote-notice-footer .btn {
  padding: 5px 10px;
  font-size: 11.5px;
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

/* Live Control Console Mode Styles */
.console-banner {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(59, 130, 246, 0.35);
  background: linear-gradient(135deg, rgba(37, 99, 235, 0.14), rgba(16, 19, 28, 0.92));
}

.console-badges {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.console-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
  border: 1px solid rgba(59, 130, 246, 0.35);
}

.console-pill.video {
  background: rgba(22, 163, 74, 0.22);
  color: #86efac;
  border-color: rgba(34, 197, 94, 0.4);
}

.console-pill.no-video {
  background: rgba(99, 102, 241, 0.22);
  color: #c7d2fe;
  border-color: rgba(129, 140, 248, 0.4);
}

.console-metrics-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 10px;
  color: #cbd5e1;
}

.console-metrics-strip strong {
  display: block;
  font-size: 11px;
  color: #f8fafc;
}

.console-subtabs {
  display: flex;
  gap: 4px;
  margin-top: 5px;
}

.console-subtab {
  flex: 1;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
  color: #cbd5e1;
  border-radius: 6px;
  padding: 4px 6px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.console-subtab.active {
  background: #2563eb;
  border-color: #3b82f6;
  color: #fff;
}

.tag-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 6px 8px;
  background: #10131c;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
}

.tag-chip {
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
  color: #cbd5e1;
  border-radius: 999px;
  padding: 2px 7px;
  font-size: 10px;
  cursor: pointer;
}

.tag-chip.active {
  background: #2563eb;
  border-color: #60a5fa;
  color: #fff;
  font-weight: 700;
}

.tag.tone-amber { background: rgba(245, 158, 11, 0.26); color: #fde68a; border: 1px solid rgba(245, 158, 11, 0.4); }
.tag.tone-orange { background: rgba(249, 115, 22, 0.24); color: #fed7aa; border: 1px solid rgba(249, 115, 22, 0.4); }
.tag.tone-emerald { background: rgba(16, 185, 129, 0.24); color: #a7f3d0; border: 1px solid rgba(16, 185, 129, 0.4); }
.tag.tone-teal { background: rgba(20, 184, 166, 0.24); color: #99f6e4; border: 1px solid rgba(20, 184, 166, 0.4); }
.tag.tone-sky { background: rgba(14, 165, 233, 0.24); color: #bae6fd; border: 1px solid rgba(14, 165, 233, 0.4); }
.tag.tone-purple { background: rgba(168, 85, 247, 0.24); color: #e9d5ff; border: 1px solid rgba(168, 85, 247, 0.4); }
.tag.tone-indigo { background: rgba(99, 102, 241, 0.24); color: #c7d2fe; border: 1px solid rgba(99, 102, 241, 0.4); }
.tag.tone-rose { background: rgba(244, 63, 94, 0.26); color: #fecdd3; border: 1px solid rgba(244, 63, 94, 0.4); }
.tag.tone-blue { background: rgba(59, 130, 246, 0.24); color: #bfdbfe; border: 1px solid rgba(59, 130, 246, 0.4); }
.tag.tone-slate { background: rgba(148, 163, 184, 0.2); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.35); }

.console-product-card {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  background: #161a26;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 9px;
  padding: 8px;
}

.console-product-thumb {
  width: 46px;
  height: 46px;
  border-radius: 6px;
  object-fit: cover;
  flex-shrink: 0;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: #0b0e15;
}

.console-product-info {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.console-product-title {
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.35;
  color: #f1f5f9;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.console-explaining-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  border: 1px solid rgba(34, 197, 94, 0.36);
  background: rgba(16, 185, 129, 0.14);
  color: #a7f3d0;
  border-radius: 7px;
  padding: 4px 8px;
  font-size: 10.5px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.console-explaining-bar:hover {
  background: rgba(16, 185, 129, 0.22);
}

.link-ref-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(96, 165, 250, 0.35);
  background: rgba(37, 99, 235, 0.16);
  color: #bfdbfe;
  border-radius: 6px;
  padding: 2px 7px;
  font-size: 10.5px;
  cursor: pointer;
}

.link-ref-chip:hover {
  background: rgba(37, 99, 235, 0.28);
}

.btn.console-toggle-active {
  background: rgba(37, 99, 235, 0.26);
  border-color: rgba(59, 130, 246, 0.55);
  color: #bfdbfe;
  font-weight: 600;
}

.btn-xs {
  padding: 2px 7px;
  font-size: 10.5px;
  border-radius: 5px;
}

.more-menu {
  margin-top: 3px;
  padding: 5px 6px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.88);
  border: 1px solid rgba(255, 255, 255, 0.12);
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.faq-collapse-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 7px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px dashed rgba(255, 255, 255, 0.14);
  font-size: 10.5px;
  color: #94a3b8;
  cursor: pointer;
}

.faq-collapse-bar:hover {
  border-color: rgba(134, 239, 172, 0.42);
  color: #e2e8f0;
}

.diag-banner {
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: rgba(217, 119, 6, 0.16);
  color: #fde68a;
  font-size: 11px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.filter-drawer {
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.console-summary-bar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid rgba(59, 130, 246, 0.28);
  background: rgba(15, 23, 42, 0.72);
  color: #e2e8f0;
  font-size: 11px;
  cursor: pointer;
}

.console-summary-bar:hover {
  border-color: rgba(96, 165, 250, 0.55);
}

.console-summary-bar.expanded {
  margin-bottom: 4px;
}

.hi-banner {
  position: sticky;
  top: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(245, 158, 11, 0.52);
  background: linear-gradient(90deg, rgba(180, 83, 9, 0.34), rgba(15, 23, 42, 0.94));
  color: #fef3c7;
  font-size: 11px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}

.hi-banner.hi-urgent {
  border-color: rgba(239, 68, 68, 0.85);
  background: linear-gradient(90deg, rgba(185, 28, 28, 0.45), rgba(24, 16, 22, 0.96));
  color: #fee2e2;
  animation: hiPulse 1.4s ease-in-out infinite;
}

.card.hi-priority {
  border-color: rgba(245, 158, 11, 0.6);
  box-shadow: inset 3px 0 0 #f59e0b;
}

.card.hi-overdue {
  border-color: rgba(239, 68, 68, 0.85);
  box-shadow: inset 3px 0 0 #ef4444;
  background: rgba(127, 29, 29, 0.18);
}

.tag.hi-wait {
  background: rgba(245, 158, 11, 0.2);
  color: #fde68a;
  border: 1px solid rgba(245, 158, 11, 0.42);
}

.tag.hi-wait.overdue {
  background: rgba(239, 68, 68, 0.28);
  color: #fecaca;
  border-color: rgba(239, 68, 68, 0.72);
  font-weight: 700;
}

.explaining-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(234, 88, 12, 0.22);
  border: 1px solid rgba(251, 146, 60, 0.55);
  color: #fed7aa;
}

@keyframes hiPulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.42); }
  50% { box-shadow: 0 0 0 4px rgba(239, 68, 68, 0.12); }
}

.ae-slot {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 2px;
}

.ae-bar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid rgba(16, 185, 129, 0.36);
  background: rgba(16, 185, 129, 0.1);
  color: #d1fae5;
  font-size: 11px;
  cursor: pointer;
}

.ae-bar.off {
  border-color: rgba(148, 163, 184, 0.25);
  background: rgba(15, 23, 42, 0.55);
  color: #cbd5e1;
}

.ae-task-card {
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid rgba(59, 130, 246, 0.5);
  background: rgba(30, 58, 138, 0.28);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11px;
  color: #dbeafe;
}

.ae-task-card.countdown {
  border-color: rgba(245, 158, 11, 0.65);
  background: rgba(146, 64, 14, 0.28);
  color: #fef3c7;
}

.ae-scene-card {
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid rgba(251, 146, 60, 0.62);
  background: linear-gradient(135deg, rgba(124, 45, 18, 0.34), rgba(15, 23, 42, 0.94));
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 11px;
  color: #ffedd5;
}

.ae-scene-top {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}

.ae-scene-thumb {
  width: 56px;
  height: 92px;
  object-fit: cover;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  flex: 0 0 auto;
  cursor: zoom-in;
  transition: transform 0.15s ease, border-color 0.15s ease;
}

.ae-scene-thumb:hover {
  transform: scale(1.04);
  border-color: rgba(251, 146, 60, 0.9);
}

.ae-lightbox {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: rgba(2, 6, 23, 0.88);
  backdrop-filter: blur(4px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 16px;
}

.ae-lightbox-img {
  max-width: min(92vw, 560px);
  max-height: 76vh;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
  object-fit: contain;
}

.ae-lightbox-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  max-width: min(92vw, 560px);
}

.ae-panel {
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(15, 23, 42, 0.78);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 11px;
}

.ae-log-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 92px;
  overflow-y: auto;
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 10.5px;
  color: #94a3b8;
}
`;
