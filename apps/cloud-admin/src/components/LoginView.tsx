import React, { useState } from 'react';
import { APP_FULL_TITLE, type CloudUserPublic } from '@douyin-assistant/shared';
import { cloudAdminApi, setStoredToken } from '../api';

interface LoginViewProps {
  onSuccess: (user: CloudUserPublic) => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await cloudAdminApi.login(username.trim(), password);
      if (!res.ok || !res.token || !res.user) {
        setError(res.error || '登录失败');
        setLoading(false);
        return;
      }
      if (res.user.role !== 'admin') {
        setError('当前账号为普通中控员工，仅管理员(老板/运营)账号可登录管理后台');
        setLoading(false);
        return;
      }
      setStoredToken(res.token);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : '网络请求失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={(e) => void handleSubmit(e)}>
        <div>
          <strong style={{ fontSize: 16 }}>{APP_FULL_TITLE}</strong>
          <div className="muted" style={{ marginTop: 4 }}>
            老板 / 运营云端管理后台（宝塔服务端）
          </div>
        </div>

        <div className="subbox muted">
          首次部署默认管理员账号：<code>admin</code>，默认密码：<code>jjzl123456</code>
          （登录后请立即修改）。
        </div>

        {error && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 7,
              background: 'rgba(220,38,38,0.18)',
              border: '1px solid rgba(239,68,68,0.45)',
              color: '#fecaca',
              fontSize: 12,
            }}
          >
            {error}
          </div>
        )}

        <div>
          <div className="muted" style={{ marginBottom: 4 }}>
            管理员账号
          </div>
          <input
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="admin"
            required
          />
        </div>

        <div>
          <div className="muted" style={{ marginBottom: 4 }}>
            密码
          </div>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="请输入密码"
            required
          />
        </div>

        <button className="btn primary" type="submit" disabled={loading} style={{ padding: '9px 14px' }}>
          {loading ? '正在登录...' : '登录管理后台'}
        </button>
      </form>
    </div>
  );
}
