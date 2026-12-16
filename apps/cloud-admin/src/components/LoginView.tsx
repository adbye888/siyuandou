import React, { useState } from 'react';
import {
  APP_FULL_TITLE,
  type CloudUserPublic,
} from '@douyin-assistant/shared';
import {
  BarChart3,
  BrainCircuit,
  LogIn,
  PackageOpen,
  Radio,
  ShieldCheck,
} from 'lucide-react';
import { cloudAdminApi, setStoredToken } from '../api';
import { type AdminThemeId } from '../theme';
import { ThemeSwitcher } from './ThemeSwitcher';

interface LoginViewProps {
  theme: AdminThemeId;
  onThemeChange: (next: AdminThemeId) => void;
  onSuccess: (user: CloudUserPublic) => void;
}

const FEATURES = [
  { icon: BarChart3, label: '实时在线监控与绩效考核' },
  { icon: PackageOpen, label: '一键生成预登录插件包' },
  { icon: BrainCircuit, label: 'AI 问题分析与话术优化' },
  { icon: ShieldCheck, label: '团队配置与操作数据统一管理' },
];

export function LoginView({ theme, onThemeChange, onSuccess }: LoginViewProps) {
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
        return;
      }
      if (res.user.role !== 'admin') {
        setError('当前账号为普通中控员工，仅管理员（老板/运营）账号可登录管理后台');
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
      <div className="login-theme-corner">
        <ThemeSwitcher theme={theme} onChange={onThemeChange} compact />
      </div>
      <section className="login-hero">
        <span className="login-kicker">
          <Radio size={14} />
          云端直播运营控制台
        </span>
        <h1 className="login-title">
          让直播中控、话术与数据
          <br />
          在一个后台里协同运转
        </h1>
        <p className="login-copy">
          {APP_FULL_TITLE} 管理端，用于统一管理在线中控、店铺配置、AI
          话术、预登录插件和直播运营数据。
        </p>
        <div className="login-feature-list">
          {FEATURES.map(({ icon: Icon, label }) => (
            <div key={label} className="login-feature">
              <Icon size={16} />
              <span>{label}</span>
            </div>
          ))}
        </div>
      </section>

      <form className="login-card" onSubmit={(e) => void handleSubmit(e)}>
        <div className="login-card-head">
          <span className="brand-mark">
            <Radio size={19} />
          </span>
          <div>
            <strong>管理员登录</strong>
            <span>老板 / 运营云端管理后台</span>
          </div>
        </div>

        {error && <div className="login-error">{error}</div>}

        <label className="login-field">
          <span>管理员账号</span>
          <input
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="请输入管理员账号"
            autoComplete="username"
            required
          />
        </label>

        <label className="login-field">
          <span>登录密码</span>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="请输入登录密码"
            autoComplete="current-password"
            required
          />
        </label>

        <button className="btn primary" type="submit" disabled={loading}>
          <LogIn size={15} />
          {loading ? '正在验证身份...' : '登录管理后台'}
        </button>
      </form>
    </div>
  );
}
