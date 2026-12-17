import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, X } from 'lucide-react';

export interface ConfirmActionRequest {
  title: string;
  subtitle?: string;
  warning: string;
  details?: string[];
  ackLabel?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => Promise<void> | void;
}

interface ConfirmActionModalProps {
  request: ConfirmActionRequest | null;
  busy?: boolean;
  onClose: () => void;
}

export function ConfirmActionModal({ request, busy = false, onClose }: ConfirmActionModalProps) {
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    setChecked(false);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, busy, onClose]);

  if (!request) return null;

  const content = (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal-card" style={{ width: 'min(480px, 100%)' }}>
        <div className="modal-head">
          <div className="modal-title-group">
            <div
              className="modal-icon"
              style={{
                background: 'rgba(239, 68, 68, 0.14)',
                borderColor: 'rgba(239, 68, 68, 0.42)',
                color: '#ef4444',
              }}
            >
              <AlertTriangle size={18} />
            </div>
            <div>
              <strong>{request.title}</strong>
              <span className="muted">
                {request.subtitle || '高风险覆盖操作 · 二次确认后才会执行'}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="btn"
            style={{ padding: '4px 6px' }}
            disabled={busy}
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <X size={15} />
          </button>
        </div>

        <div
          className="subbox"
          style={{
            borderColor: 'rgba(239, 68, 68, 0.4)',
            background: 'rgba(239, 68, 68, 0.07)',
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.55 }}>{request.warning}</div>
          {request.details && request.details.length > 0 && (
            <div className="col" style={{ gap: 4, marginTop: 8 }}>
              {request.details.map((line, idx) => (
                <div key={idx} className="muted" style={{ fontSize: 12 }}>
                  • {line}
                </div>
              ))}
            </div>
          )}
        </div>

        <label
          className="check-row"
          style={{
            cursor: 'pointer',
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-subtle)',
            fontSize: 12.5,
          }}
        >
          <input
            type="checkbox"
            checked={checked}
            disabled={busy}
            onChange={(e) => setChecked(e.target.checked)}
          />
          <span>
            {request.ackLabel || '我已核对影响范围，确认执行覆盖操作（未选默认推荐走增量合并）'}
          </span>
        </label>

        <div className="modal-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {request.cancelLabel || '取消'}
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={!checked || busy}
            onClick={async () => {
              await request.onConfirm();
              onClose();
            }}
          >
            {busy ? '执行中...' : request.confirmLabel || '确认执行覆盖'}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
