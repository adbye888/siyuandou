import React, { useCallback, useEffect, useState } from 'react';
import {
  APP_FULL_TITLE,
  compareExtensionVersions,
  formatDateKey,
  type CloudOnlineOperator,
  type CloudUserPublic,
  type CloudWsServerMessage,
  type ExtensionLatestInfo,
  type StoreProfile,
} from '@douyin-assistant/shared';
import {
  BookOpenText,
  BrainCircuit,
  KeyRound,
  LayoutDashboard,
  LogOut,
  PackageOpen,
  Radio,
  SlidersHorizontal,
  UsersRound,
  Wifi,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cloudAdminApi, getStoredToken, setStoredToken } from './api';
import { DashboardView } from './components/DashboardView';
import { ExtensionCenterView } from './components/ExtensionCenterView';
import { HelpView } from './components/HelpView';
import { InsightsView } from './components/InsightsView';
import { LoginView } from './components/LoginView';
import { RemoteControlView } from './components/RemoteControlView';
import { UsersView } from './components/UsersView';

type TabKey = 'dashboard' | 'users' | 'remote' | 'insights' | 'plugins' | 'help';

interface NavItem {
  key: TabKey;
  label: string;
  shortLabel: string;
  title: string;
  description: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  {
    key: 'dashboard',
    label: '实时监控与考核',
    shortLabel: '监控',
    title: '实时监控与考核',
    description: '在线中控、操作流水与团队绩效一屏掌握',
    icon: LayoutDashboard,
  },
  {
    key: 'users',
    label: '员工账号管理',
    shortLabel: '员工',
    title: '员工账号管理',
    description: '维护中控账号、店铺绑定与登录权限',
    icon: UsersRound,
  },
  {
    key: 'remote',
    label: '远程配置与提示词',
    shortLabel: '配置',
    title: '远程配置与提示词',
    description: '统一管理 AI 接口、提示词、话术库与多店配置',
    icon: SlidersHorizontal,
  },
  {
    key: 'insights',
    label: '问题分析与 AI 优化',
    shortLabel: '洞察',
    title: '问题分析与 AI 优化',
    description: '聚合真实买家问题，生成并下发话术优化方案',
    icon: BrainCircuit,
  },
  {
    key: 'plugins',
    label: '预配置插件包',
    shortLabel: '插件',
    title: '预配置插件包',
    description: '一键打包插件、登录凭证、店铺与团队配置',
    icon: PackageOpen,
  },
  {
    key: 'help',
    label: '使用说明与部署',
    shortLabel: '说明',
    title: '使用说明与自动部署',
    description: '团队操作手册、宝塔 Webhook 与部署日志',
    icon: BookOpenText,
  },
];

export function App() {
  const [user, setUser] = useState<CloudUserPublic | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<TabKey>('dashboard');
  const [users, setUsers] = useState<CloudUserPublic[]>([]);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [onlineOperators, setOnlineOperators] = useState<CloudOnlineOperator[]>([]);
  const [latestExtensionAppVersion, setLatestExtensionAppVersion] = useState('');
  const [latestExtensionBuildId, setLatestExtensionBuildId] = useState('');
  const [latestExtension, setLatestExtension] = useState<ExtensionLatestInfo | null>(null);
  const [focusUserId, setFocusUserId] = useState<string | undefined>(undefined);
  const [wsConnected, setWsConnected] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);

  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');

  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
  }, []);

  const selectTab = useCallback((next: TabKey) => {
    if (next === 'remote') setFocusUserId(undefined);
    setTab(next);
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  }, []);

  useEffect(() => {
    document.title = `${APP_FULL_TITLE} · 云端运营后台`;
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadMetadata = useCallback(async () => {
    const [uRes, cRes, oRes] = await Promise.all([
      cloudAdminApi.getUsers(),
      cloudAdminApi.getTeamConfig(),
      cloudAdminApi.getOverview(formatDateKey()),
    ]);
    if (uRes.ok) setUsers(uRes.users);
    if (cRes.ok && cRes.state?.stores) setStores(cRes.state.stores);
    if (oRes.ok) {
      setOnlineOperators(oRes.online);
      if (oRes.latestExtensionAppVersion) setLatestExtensionAppVersion(oRes.latestExtensionAppVersion);
      if (oRes.latestExtensionBuildId) setLatestExtensionBuildId(oRes.latestExtensionBuildId);
      if (oRes.latestExtension) setLatestExtension(oRes.latestExtension);
    }
  }, []);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setCheckingAuth(false);
      return;
    }
    void (async () => {
      const me = await cloudAdminApi.me();
      if (me.ok && me.user && me.user.role === 'admin') {
        if (me.token) setStoredToken(me.token);
        setUser(me.user);
        if (me.user.mustChangePassword) setPwdModalOpen(true);
        await loadMetadata();
      } else {
        setStoredToken('');
      }
      setCheckingAuth(false);
    })();
  }, [loadMetadata]);

  useEffect(() => {
    if (!user) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const token = getStoredToken();
      if (!token) return;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/ws/admin?token=${encodeURIComponent(token)}`);
      ws.addEventListener('open', () => setWsConnected(true));
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as CloudWsServerMessage;
          if (msg.type === 'ONLINE_SNAPSHOT') {
            setOnlineOperators(msg.payload);
          }
        } catch {
          // ignore malformed socket payloads
        }
      });
      ws.addEventListener('close', () => {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      });
    };
    connect();
    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [user]);

  useEffect(() => {
    if (!user) return;
    if (tab === 'users' || tab === 'plugins') {
      void loadMetadata();
    }
  }, [tab, user, loadMetadata]);

  if (checkingAuth) {
    return (
      <div className="loading-shell">
        <div className="loading-card">
          <span className="loading-ring" />
          <strong>正在连接云端控制台</strong>
          <span className="muted">校验管理员身份与实时监控通道...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        onSuccess={(nextUser) => {
          setUser(nextUser);
          if (nextUser.mustChangePassword) setPwdModalOpen(true);
          void loadMetadata();
        }}
      />
    );
  }

  const currentMeta = NAV_ITEMS.find((item) => item.key === tab) || NAV_ITEMS[0];
  const outdatedOnlineCount = onlineOperators.filter(
    (op) =>
      compareExtensionVersions({
        clientType: op.clientType,
        clientAppVersion: op.appVersion,
        clientBuildId: op.buildId,
        latest: latestExtension,
        latestAppVersion: latestExtensionAppVersion,
        latestBuildId: latestExtensionBuildId,
      }).isOutdated,
  ).length;

  const renderNavItems = (mobile = false) =>
    NAV_ITEMS.map((item) => {
      const Icon = item.icon;
      const badge =
        item.key === 'users'
          ? users.length
          : item.key === 'dashboard' && onlineOperators.length > 0
            ? onlineOperators.length
            : undefined;
      return (
        <button
          key={item.key}
          type="button"
          className={`${mobile ? 'mobile-nav-btn' : 'nav-btn'} ${tab === item.key ? 'active' : ''}`}
          onClick={() => selectTab(item.key)}
          aria-current={tab === item.key ? 'page' : undefined}
          title={item.title}
        >
          <Icon size={mobile ? 18 : 17} strokeWidth={1.8} />
          <span>{mobile ? item.shortLabel : item.label}</span>
          {badge !== undefined && <span className="nav-badge">{badge}</span>}
        </button>
      );
    });

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark">
            <Radio size={19} strokeWidth={2} />
          </div>
          <div>
            <strong>直播中控</strong>
            <span>云端运营后台</span>
          </div>
        </div>

        <div className="sidebar-section">工作台</div>
        <nav className="nav-tabs" aria-label="后台主导航">
          {renderNavItems(false)}
        </nav>

        <div className="sidebar-footer">
          <div className={`sidebar-status ${wsConnected ? 'online' : 'offline'}`}>
            <span className="status-dot" />
            <div>
              <strong>{wsConnected ? '实时通道已连接' : '正在重连实时通道'}</strong>
              <span>{onlineOperators.length} 位中控在线</span>
            </div>
          </div>

          <div className="sidebar-user">
            <div className="avatar">{user.displayName.slice(0, 1)}</div>
            <div className="sidebar-user-meta">
              <strong>{user.displayName}</strong>
              <span>超级管理员</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setPwdModalOpen(true)}
              title="修改密码"
              aria-label="修改密码"
            >
              <KeyRound size={16} />
            </button>
            <button
              type="button"
              className="icon-btn danger"
              onClick={() => {
                setStoredToken('');
                setUser(null);
              }}
              title="退出登录"
              aria-label="退出登录"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            <div className="mobile-brand">
              <div className="brand-mark">
                <Radio size={18} />
              </div>
              <div>
                <strong>直播中控</strong>
                <span>云端运营后台</span>
              </div>
            </div>
            <div className="page-heading">
              <span className="eyebrow">运营控制台 / {currentMeta.shortLabel}</span>
              <h1>{currentMeta.title}</h1>
              <p>{currentMeta.description}</p>
            </div>
          </div>

          <div className="topbar-actions">
            {latestExtensionAppVersion && (
              <span
                className="status-pill"
                title={
                  latestExtension
                    ? `构建 ID：${latestExtension.buildId} · 构建时间：${new Date(latestExtension.builtAt).toLocaleString('zh-CN')}`
                    : `最新插件版本 v${latestExtensionAppVersion}`
                }
              >
                <span>
                  最新插件 v{latestExtensionAppVersion}
                  {latestExtension ? ` (#${latestExtension.revision})` : ''}
                </span>
              </span>
            )}
            {outdatedOnlineCount > 0 && (
              <button
                type="button"
                className="status-pill offline btn-pill"
                onClick={() => selectTab('plugins')}
                title="点击前往预配置插件包下载新版发给对应员工"
              >
                <span>{outdatedOnlineCount} 人插件待更新</span>
              </button>
            )}
            <span className={`status-pill ${wsConnected ? 'online' : 'offline'}`}>
              {wsConnected ? <Wifi size={14} /> : <WifiOff size={14} />}
              <span>{wsConnected ? `${onlineOperators.length} 人在线` : '连接重试中'}</span>
            </span>
            <div className="mobile-account-actions">
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPwdModalOpen(true)}
                aria-label="修改密码"
                title="修改密码"
              >
                <KeyRound size={17} />
              </button>
              <button
                type="button"
                className="icon-btn danger"
                onClick={() => {
                  setStoredToken('');
                  setUser(null);
                }}
                aria-label="退出登录"
                title="退出登录"
              >
                <LogOut size={17} />
              </button>
            </div>
          </div>
        </header>

        {toast && (
          <div className={`app-toast ${toast.err ? 'err' : ''}`} role="status">
            <span>{toast.msg}</span>
            <button type="button" className="toast-close" onClick={() => setToast(null)}>
              <X size={15} />
            </button>
          </div>
        )}

        <main className="main-wrap">
          {tab === 'dashboard' && (
            <DashboardView
              users={users}
              onlineOperators={onlineOperators}
              latestExtensionAppVersion={latestExtensionAppVersion}
              latestExtensionBuildId={latestExtensionBuildId}
              latestExtension={latestExtension}
              onOpenUserOverride={(uid) => {
                setFocusUserId(uid);
                setTab('remote');
                window.requestAnimationFrame(() => window.scrollTo({ top: 0 }));
              }}
              onNotify={notify}
            />
          )}

          {tab === 'users' && (
            <UsersView
              users={users}
              stores={stores}
              onlineOperators={onlineOperators}
              latestExtension={latestExtension}
              onRefresh={loadMetadata}
              onOpenUserOverride={(uid) => {
                setFocusUserId(uid);
                setTab('remote');
                window.requestAnimationFrame(() => window.scrollTo({ top: 0 }));
              }}
              onNotify={notify}
            />
          )}

          {tab === 'remote' && (
            <RemoteControlView
              users={users}
              focusUserId={focusUserId}
              onClearFocusUser={() => setFocusUserId(undefined)}
              onNotify={notify}
            />
          )}

          {tab === 'insights' && (
            <InsightsView users={users} stores={stores} onNotify={notify} />
          )}

          {tab === 'plugins' && (
            <ExtensionCenterView
              users={users}
              stores={stores}
              onlineOperators={onlineOperators}
              latestExtension={latestExtension}
              onNotify={notify}
            />
          )}

          {tab === 'help' && <HelpView />}
        </main>

        <nav className="mobile-nav" aria-label="移动端主导航">
          {renderNavItems(true)}
        </nav>
      </div>

      {pwdModalOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.currentTarget === e.target && !user.mustChangePassword) {
              setPwdModalOpen(false);
            }
          }}
        >
          <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="pwd-title">
            <div className="modal-head">
              <div className="modal-title-group">
                <span className="modal-icon">
                  <KeyRound size={18} />
                </span>
                <div>
                  <strong id="pwd-title">
                    {user.mustChangePassword ? '首次登录请修改默认密码' : '修改管理员密码'}
                  </strong>
                  <span className="muted">更新后请使用新密码登录云端后台</span>
                </div>
              </div>
              {!user.mustChangePassword && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setPwdModalOpen(false)}
                  aria-label="关闭密码弹窗"
                >
                  <X size={17} />
                </button>
              )}
            </div>

            <div className="modal-form">
              <label>
                <span>原密码</span>
                <input
                  className="input"
                  type="password"
                  placeholder="请输入当前密码"
                  value={oldPwd}
                  onChange={(e) => setOldPwd(e.target.value)}
                />
              </label>
              <label>
                <span>新密码</span>
                <input
                  className="input"
                  type="password"
                  placeholder="至少 6 位"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                />
              </label>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                disabled={user.mustChangePassword}
                onClick={() => setPwdModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  const res = await cloudAdminApi.changePassword(oldPwd, newPwd);
                  if (res.ok) {
                    setPwdModalOpen(false);
                    setOldPwd('');
                    setNewPwd('');
                    setUser({ ...user, mustChangePassword: false });
                    notify('管理员密码修改成功');
                  } else {
                    notify(res.error || '修改失败', true);
                  }
                }}
              >
                确认修改
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
