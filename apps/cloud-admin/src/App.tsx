import React, { useCallback, useEffect, useState } from 'react';
import {
  APP_FULL_TITLE,
  formatDateKey,
  type CloudOnlineOperator,
  type CloudUserPublic,
  type CloudWsServerMessage,
  type StoreProfile,
} from '@douyin-assistant/shared';
import { cloudAdminApi, getStoredToken, setStoredToken } from './api';
import { DashboardView } from './components/DashboardView';
import { ExtensionCenterView } from './components/ExtensionCenterView';
import { HelpView } from './components/HelpView';
import { InsightsView } from './components/InsightsView';
import { LoginView } from './components/LoginView';
import { RemoteControlView } from './components/RemoteControlView';
import { UsersView } from './components/UsersView';

type TabKey = 'dashboard' | 'users' | 'remote' | 'insights' | 'plugins' | 'help';

export function App() {
  const [user, setUser] = useState<CloudUserPublic | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<TabKey>('dashboard');
  const [users, setUsers] = useState<CloudUserPublic[]>([]);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [onlineOperators, setOnlineOperators] = useState<CloudOnlineOperator[]>([]);
  const [focusUserId, setFocusUserId] = useState<string | undefined>(undefined);
  const [wsConnected, setWsConnected] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);

  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');

  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
  }, []);

  useEffect(() => {
    document.title = `${APP_FULL_TITLE} · 老板管理后台`;
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(t);
  }, [toast]);

  const loadMetadata = useCallback(async () => {
    const [uRes, cRes, oRes] = await Promise.all([
      cloudAdminApi.getUsers(),
      cloudAdminApi.getTeamConfig(),
      cloudAdminApi.getOverview(formatDateKey()),
    ]);
    if (uRes.ok) setUsers(uRes.users);
    if (cRes.ok && cRes.state?.stores) setStores(cRes.state.stores);
    if (oRes.ok) setOnlineOperators(oRes.online);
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
          // ignore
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
      <div className="login-shell muted">
        <div>正在验证云端登录状态...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        onSuccess={(u) => {
          setUser(u);
          if (u.mustChangePassword) setPwdModalOpen(true);
          void loadMetadata();
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>{APP_FULL_TITLE} · 老板运营管理后台</span>
          <span className={`tag ${wsConnected ? 'ok' : 'amber'}`}>
            {wsConnected ? `● 实时监控已连接 (${onlineOperators.length}人在线)` : '○ 重连中'}
          </span>
        </div>

        <nav className="nav-tabs">
          <button
            className={`nav-btn ${tab === 'dashboard' ? 'active' : ''}`}
            onClick={() => setTab('dashboard')}
          >
            实时监控与考核报表
          </button>
          <button
            className={`nav-btn ${tab === 'users' ? 'active' : ''}`}
            onClick={() => setTab('users')}
          >
            员工账号管理 ({users.length})
          </button>
          <button
            className={`nav-btn ${tab === 'remote' ? 'active' : ''}`}
            onClick={() => setTab('remote')}
          >
            远程配置与提示词下发
          </button>
          <button
            className={`nav-btn ${tab === 'insights' ? 'active' : ''}`}
            onClick={() => setTab('insights')}
          >
            问题分析与 AI 话术优化
          </button>
          <button
            className={`nav-btn ${tab === 'plugins' ? 'active' : ''}`}
            onClick={() => setTab('plugins')}
          >
            预配置插件与登录包
          </button>
          <button
            className={`nav-btn ${tab === 'help' ? 'active' : ''}`}
            onClick={() => setTab('help')}
          >
            使用说明与自动部署
          </button>
        </nav>

        <div className="row">
          <span className="muted">{user.displayName}</span>
          <button className="btn" onClick={() => setPwdModalOpen(true)}>
            改密
          </button>
          <button
            className="btn danger"
            onClick={() => {
              setStoredToken('');
              setUser(null);
            }}
          >
            退出
          </button>
        </div>
      </header>

      {toast && (
        <div className={`banner-toast ${toast.err ? 'err' : ''}`}>
          <span>{toast.msg}</span>
          <button className="btn" onClick={() => setToast(null)}>
            关闭
          </button>
        </div>
      )}

      <main className="main-wrap">
        {pwdModalOpen && (
          <div className="card" style={{ borderColor: '#f59e0b' }}>
            <div className="between">
              <strong>
                {user.mustChangePassword ? '⚠️ 首次登录安全提示：请修改默认管理员密码' : '修改管理员密码'}
              </strong>
              {!user.mustChangePassword && (
                <button className="btn" onClick={() => setPwdModalOpen(false)}>
                  取消
                </button>
              )}
            </div>
            <div className="row wrap">
              <input
                className="input"
                style={{ width: 200 }}
                type="password"
                placeholder="原密码"
                value={oldPwd}
                onChange={(e) => setOldPwd(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 200 }}
                type="password"
                placeholder="新密码（至少6位）"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
              />
              <button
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
        )}

        {tab === 'dashboard' && (
          <DashboardView
            users={users}
            onlineOperators={onlineOperators}
            onOpenUserOverride={(uid) => {
              setFocusUserId(uid);
              setTab('remote');
            }}
            onNotify={notify}
          />
        )}

        {tab === 'users' && (
          <UsersView
            users={users}
            stores={stores}
            onRefresh={loadMetadata}
            onOpenUserOverride={(uid) => {
              setFocusUserId(uid);
              setTab('remote');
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
          <ExtensionCenterView users={users} stores={stores} onNotify={notify} />
        )}

        {tab === 'help' && <HelpView />}
      </main>
    </div>
  );
}
