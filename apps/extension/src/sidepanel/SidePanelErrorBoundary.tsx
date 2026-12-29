import React from 'react';

export interface SidePanelErrorBoundaryProps {
  children: React.ReactNode;
}

export interface SidePanelErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorDetail: string;
  copyStatus: 'idle' | 'copied' | 'failed';
}

const MAX_DISPLAY_ERROR_CHARS = 600;

function extractErrorText(error: unknown): { message: string; detail: string } {
  if (error instanceof Error) {
    const headline = error.message
      ? `${error.name || 'Error'}: ${error.message}`
      : error.name || 'Unknown Error';
    const detail = error.stack ? `${headline}\n${error.stack}` : headline;
    const message =
      headline.length > MAX_DISPLAY_ERROR_CHARS
        ? `${headline.slice(0, MAX_DISPLAY_ERROR_CHARS)}...`
        : headline;
    return { message, detail };
  }
  const raw =
    typeof error === 'string'
      ? error
      : (() => {
          try {
            return JSON.stringify(error);
          } catch {
            return String(error);
          }
        })();
  const fallback = raw || '未知渲染错误';
  const message =
    fallback.length > MAX_DISPLAY_ERROR_CHARS
      ? `${fallback.slice(0, MAX_DISPLAY_ERROR_CHARS)}...`
      : fallback;
  return { message, detail: fallback };
}

export class SidePanelErrorBoundary extends React.Component<
  SidePanelErrorBoundaryProps,
  SidePanelErrorBoundaryState
> {
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(props: SidePanelErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      errorDetail: '',
      copyStatus: 'idle',
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<SidePanelErrorBoundaryState> {
    const { message, detail } = extractErrorText(error);
    return {
      hasError: true,
      errorMessage: message,
      errorDetail: detail,
      copyStatus: 'idle',
    };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    try {
      console.error('[SidePanelErrorBoundary] Uncaught render error:', error, info?.componentStack);
    } catch {
      // ignore console failures
    }
    if (info?.componentStack) {
      this.setState((prev) => ({
        ...prev,
        errorDetail: `${prev.errorDetail || prev.errorMessage}\nComponent Stack:${info.componentStack}`,
      }));
    }
  }

  override componentWillUnmount(): void {
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
  }

  private scheduleCopyStatusReset = (): void => {
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
    }
    this.copyResetTimer = setTimeout(() => {
      this.copyResetTimer = null;
      this.setState({ copyStatus: 'idle' });
    }, 2000);
  };

  private handleReload = (): void => {
    try {
      if (typeof window !== 'undefined' && window.location) {
        window.location.reload();
      }
    } catch {
      // ignore reload error
    }
  };

  private handleCopyError = async (): Promise<void> => {
    const payload = this.state.errorDetail || this.state.errorMessage || '侧边栏渲染异常';
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== 'undefined' && document.body) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = payload;
        textarea.setAttribute('readonly', 'true');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    this.setState({ copyStatus: copied ? 'copied' : 'failed' });
    this.scheduleCopyStatusReset();
  };

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const copyLabel =
      this.state.copyStatus === 'copied'
        ? '已复制错误信息'
        : this.state.copyStatus === 'failed'
          ? '复制失败，请手动选中'
          : '复制错误信息';

    return (
      <div className="sp-shell sp-guard-shell" role="alert">
        <div className="sp-guard-card">
          <span className="sp-guard-badge">侧边栏渲染异常</span>
          <strong>界面渲染遇到错误，已自动拦截黑屏</strong>
          <span className="sp-muted">
            可点击下方按钮重新加载侧边栏，或复制错误信息反馈排查。
          </span>
          <pre
            style={{
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontSize: 11,
              maxHeight: 160,
              overflow: 'auto',
              background: 'rgba(255,255,255,0.04)',
              padding: 8,
              borderRadius: 6,
              margin: 0,
            }}
          >
            {this.state.errorMessage}
          </pre>
          <div className="sp-row">
            <button type="button" className="sp-btn primary" onClick={this.handleReload}>
              重新加载面板
            </button>
            <button
              type="button"
              className="sp-btn"
              onClick={() => void this.handleCopyError()}
            >
              {copyLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
