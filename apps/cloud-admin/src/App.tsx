import React, { useCallback, useEffect, useState } from 'react';
import {
  APP_FULL_TITLE,
  canAdminManageAsrAccounts,
  canAdminManageAudioScripts,
  compareExtensionVersions,
  formatDateKey,
  type CloudOnlineOperator,
  type CloudUserPublic,
  type CloudWsServerMessage,
  type ExtensionLatestInfo,
  type StoreProfile,
} from '@douyin-assistant/shared';
import {
  BarChart3,
  BookOpenText,
  BrainCircuit,
  CalendarCheck2,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  LibraryBig,
  LogOut,
  Menu,
  Mic,
  PackageOpen,
  Radio,
  Send,
  Sparkles,
  Store,
  UsersRound,
  Wifi,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cloudAdminApi, getStoredToken, setStoredToken } from './api';
import { AudioScriptStudioView } from './components/AudioScriptStudioView';
import { DailyDigestView } from './components/DailyDigestView';
import { DashboardView } from './components/DashboardView';
import { ExtensionCenterView } from './components/ExtensionCenterView';
import { HelpView } from './components/HelpView';
import { InsightsView } from './components/InsightsView';
import type { LibrarySubTab } from './components/KnowledgeLibraryEditor';
import { LiveWarRoomView } from './components/live-war-room/LiveWarRoomView';
import { LoginView } from './components/LoginView';
import { RemoteControlView, type RemoteConfigSection } from './components/RemoteControlView';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { UsersView } from './components/UsersView';
import { applyTheme, getSavedTheme, type AdminThemeId } from './theme';

type TabKey =
  | 'dashboard'
  | 'live_screen'
  | 'daily_digest'
  | 'audio_studio'
  | 'users'
  | 'insights'
  | 'knowledge'
  | 'stores'
  | 'ai_config'
  | 'remote_dispatch'
  | 'plugins'
  | 'help';

type NavGroupKey = 'monitor' | 'library' | 'system';

interface NavItem {
  key: TabKey;
  group: NavGroupKey;
  label: string;
  shortLabel: string;
  title: string;
  description: string;
  icon: LucideIcon;
}

const NAV_GROUPS: Array<{ key: NavGroupKey; label: string }> = [
  { key: 'monitor', label: '监控与洞察' },
  { key: 'library', label: '店铺与知识库' },
  { key: 'system', label: 'AI 与系统配置' },
];

const NAV_ITEMS: NavItem[] = [
  {
    key: 'dashboard',
    group: 'monitor',
    label: '实时监控与考核',
    shortLabel: '监控',
    title: '实时监控与考核',
    description: '在线中控、浏览器画面/标签巡检与团队绩效一屏掌握',
    icon: LayoutDashboard,
  },
  {
    key: 'live_screen',
    group: 'monitor',
    label: '直播中控运营大屏',
    shortLabel: '运营大屏',
    title: '直播中控运营大屏',
    description: '全链路串联成交走势、主播/管理员话术过滤、买家意图标签、值班绩效与商品转化漏斗',
    icon: BarChart3,
  },
  {
    key: 'daily_digest',
    group: 'monitor',
    label: '每日复盘与暖场推荐',
    shortLabel: '每日复盘',
    title: '每日自动复盘总结与高频暖场推荐',
    description: '按店铺自动汇总每日真实买家高频问题（排除己方小号），审核后一键加入暖场库并下发',
    icon: CalendarCheck2,
  },
  {
    key: 'audio_studio',
    group: 'monitor',
    label: '直播录音与话术工坊',
    shortLabel: '录音工坊',
    title: '直播录音与话术工坊',
    description: '复盘直播录音逐字稿、拆解同行话术生成合规口播脚本并监控腾讯云 ASR 池额度',
    icon: Mic,
  },
  {
    key: 'users',
    group: 'monitor',
    label: '员工账号管理',
    shortLabel: '员工',
    title: '员工账号管理',
    description: '维护中控账号、店铺绑定与登录权限',
    icon: UsersRound,
  },
  {
    key: 'insights',
    group: 'monitor',
    label: '问题分析与 AI 优化',
    shortLabel: '洞察',
    title: '问题分析与 AI 优化',
    description: '聚合真实买家问题与上下文追问，生成并下发话术优化方案',
    icon: BrainCircuit,
  },
  {
    key: 'knowledge',
    group: 'library',
    label: '知识库与商品链接',
    shortLabel: '知识库',
    title: '知识库与商品链接管理',
    description: '先选择店铺，再用快捷下拉与模板录入商品链接、知识库、FAQ 与暖场',
    icon: LibraryBig,
  },
  {
    key: 'stores',
    group: 'library',
    label: '多店铺与跨店复制',
    shortLabel: '店铺',
    title: '多店铺与跨店复制',
    description: '配置直播间自动识别规则与跨店一键复制话术/题库',
    icon: Store,
  },
  {
    key: 'ai_config',
    group: 'system',
    label: 'AI 模型与提示词',
    shortLabel: 'AI配置',
    title: 'AI 模型与提示词管理',
    description: '配置团队主/兜底模型通道、提示词模板、变量开关与测速',
    icon: Sparkles,
  },
  {
    key: 'remote_dispatch',
    group: 'system',
    label: '远程下发与员工覆盖',
    shortLabel: '下发',
    title: '远程下发与员工覆盖',
    description: '配置模块下发、绩效考核门槛、员工专属配置与配置包导入导出',
    icon: Send,
  },
  {
    key: 'plugins',
    group: 'system',
    label: '预配置插件包',
    shortLabel: '插件',
    title: '预配置插件包',
    description: '一键打包插件、登录凭证、店铺与团队配置，比对员工版本',
    icon: PackageOpen,
  },
  {
    key: 'help',
    group: 'system',
    label: '使用说明与部署',
    shortLabel: '说明',
    title: '使用说明与自动部署',
    description: '团队操作手册、宝塔 Webhook 与部署日志',
    icon: BookOpenText,
  },
];

function isRemoteConfigTab(tab: TabKey): tab is RemoteConfigSection {
  return (
    tab === 'knowledge' ||
    tab === 'stores' ||
    tab === 'ai_config' ||
    tab === 'remote_dispatch'
  );
}

const ACTIVE_TAB_STORAGE_KEY = 'douyin_admin_active_tab_v1';
const MOBILE_PRIMARY_TABS: TabKey[] = ['dashboard', 'live_screen', 'insights', 'knowledge'];

const VALID_LIBRARY_SUB_TABS: ReadonlySet<LibrarySubTab> = new Set([
  'products',
  'knowledge',
  'faqs',
  'warmups',
  'journeys',
  'liveAutomation',
]);

function parseAdminHashRoute(
  hash: string,
): { tab: TabKey; librarySubTab?: LibrarySubTab } | null {
  const clean = (hash || '').replace(/^#\/?/, '').trim();
  if (!clean) return null;
  const [rawRoute, rawQuery = ''] = clean.split('?');
  const route = rawRoute.trim().toLowerCase();
  const params = new URLSearchParams(rawQuery);
  const rawSub = (params.get('tab') || params.get('subTab') || '').trim();
  const librarySubTab = VALID_LIBRARY_SUB_TABS.has(rawSub as LibrarySubTab)
    ? (rawSub as LibrarySubTab)
    : undefined;

  if (route === 'library' || route === 'knowledge') {
    return { tab: 'knowledge', librarySubTab };
  }
  if (route === 'liveautomation') {
    return { tab: 'knowledge', librarySubTab: 'liveAutomation' };
  }
  return null;
}

function getInitialTab(): TabKey {
  try {
    const hashRoute = parseAdminHashRoute(window.location.hash);
    if (hashRoute) return hashRoute.tab;
  } catch {
    // ignore
  }
  try {
    const raw = window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (raw && NAV_ITEMS.some((item) => item.key === raw)) {
      return raw as TabKey;
    }
  } catch {
    // ignore
  }
  return 'dashboard';
}

function getInitialLibrarySubTabRequest(): { subTab: LibrarySubTab; nonce: number } | null {
  try {
    const hashRoute = parseAdminHashRoute(window.location.hash);
    if (hashRoute?.librarySubTab) {
      return { subTab: hashRoute.librarySubTab, nonce: 1 };
    }
  } catch {
    // ignore
  }
  return null;
}

export function App() {
  const [user, setUser] = useState<CloudUserPublic | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<TabKey>(getInitialTab);
  const [librarySubTabReq, setLibrarySubTabReq] = useState<{
    subTab: LibrarySubTab;
    nonce: number;
  } | null>(getInitialLibrarySubTabRequest);
  const [theme, setTheme] = useState<AdminThemeId>(getSavedTheme);
  const [users, setUsers] = useState<CloudUserPublic[]>([]);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [onlineOperators, setOnlineOperators] = useState<CloudOnlineOperator[]>([]);
  const [latestExtensionAppVersion, setLatestExtensionAppVersion] = useState('');
  const [latestExtensionBuildId, setLatestExtensionBuildId] = useState('');
  const [latestExtension, setLatestExtension] = useState<ExtensionLatestInfo | null>(null);
  const [pendingDigestCount, setPendingDigestCount] = useState(0);
  const [focusUserId, setFocusUserId] = useState<string | undefined>(undefined);
  const [wsConnected, setWsConnected] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);

  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
  }, []);

  const selectTab = useCallback((next: TabKey) => {
    if (next !== 'remote_dispatch') setFocusUserId(undefined);
    if (next !== 'knowledge') setLibrarySubTabReq(null);
    setTab(next);
    setMobileDrawerOpen(false);
    try {
      window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, next);
      if (next !== 'knowledge' && window.location.hash) {
        const parsed = parseAdminHashRoute(window.location.hash);
        if (parsed) {
          window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
        }
      }
    } catch {
      // ignore
    }
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      const parsed = parseAdminHashRoute(window.location.hash);
      if (!parsed) return;
      setTab(parsed.tab);
      setMobileDrawerOpen(false);
      if (parsed.librarySubTab) {
        setLibrarySubTabReq((prev) => ({
          subTab: parsed.librarySubTab!,
          nonce: (prev?.nonce || 0) + 1,
        }));
      }
      try {
        window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, parsed.tab);
      } catch {
        // ignore
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMobileDrawerOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [mobileDrawerOpen]);

  const handleThemeChange = useCallback((next: AdminThemeId) => {
    applyTheme(next);
    setTheme(next);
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
    const [uRes, cRes, oRes, dRes] = await Promise.all([
      cloudAdminApi.getUsers(),
      cloudAdminApi.getTeamConfig(),
      cloudAdminApi.getOverview(formatDateKey()),
      cloudAdminApi.getDailyDigests().catch(() => null),
    ]);
    if (uRes.ok) setUsers(uRes.users);
    if (cRes.ok && cRes.state?.stores) setStores(cRes.state.stores);
    if (oRes.ok) {
      setOnlineOperators(oRes.online);
      if (oRes.latestExtensionAppVersion) setLatestExtensionAppVersion(oRes.latestExtensionAppVersion);
      if (oRes.latestExtensionBuildId) setLatestExtensionBuildId(oRes.latestExtensionBuildId);
      if (oRes.latestExtension) setLatestExtension(oRes.latestExtension);
    }
    if (dRes?.ok) {
      setPendingDigestCount(dRes.totalPendingWarmups || 0);
    }
  }, []);

  useEffect(() => {
    const handleAuthExpired = () => {
      setUser(null);
      setWsConnected(false);
      setPwdModalOpen(false);
    };
    window.addEventListener('jjzl-auth-expired', handleAuthExpired);
    return () => window.removeEventListener('jjzl-auth-expired', handleAuthExpired);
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

  const canSeeAudioStudio = Boolean(
    user && (canAdminManageAudioScripts(user) || canAdminManageAsrAccounts(user)),
  );

  useEffect(() => {
    if (user && tab === 'audio_studio' && !canSeeAudioStudio) {
      setTab('dashboard');
    }
  }, [user, tab, canSeeAudioStudio]);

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
        theme={theme}
        onThemeChange={handleThemeChange}
        onSuccess={(nextUser) => {
          setUser(nextUser);
          if (nextUser.mustChangePassword) setPwdModalOpen(true);
          void loadMetadata();
        }}
      />
    );
  }

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => item.key !== 'audio_studio' || canSeeAudioStudio,
  );
  const currentMeta = visibleNavItems.find((item) => item.key === tab) || visibleNavItems[0];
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

  const renderSingleNavItem = (item: NavItem, mobile = false) => {
    const Icon = item.icon;
    const badge =
      item.key === 'users'
        ? users.length
        : item.key === 'dashboard' && onlineOperators.length > 0
          ? onlineOperators.length
          : item.key === 'daily_digest' && pendingDigestCount > 0
            ? pendingDigestCount
            : item.key === 'plugins' && outdatedOnlineCount > 0
              ? outdatedOnlineCount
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
  };

  const renderDesktopNavGroups = () =>
    NAV_GROUPS.map((group) => (
      <div key={group.key} className="sidebar-group">
        <div className="sidebar-section">{group.label}</div>
        <div className="nav-tabs">
          {visibleNavItems.filter((item) => item.group === group.key).map((item) =>
            renderSingleNavItem(item, false),
          )}
        </div>
      </div>
    ));

  const renderMobileNavItems = () => {
    const primaryItems = MOBILE_PRIMARY_TABS.map((key) =>
      NAV_ITEMS.find((item) => item.key === key),
    ).filter((item): item is NavItem => Boolean(item));
    const moreActive = mobileDrawerOpen || !MOBILE_PRIMARY_TABS.includes(tab);
    return (
      <>
        {primaryItems.map((item) => renderSingleNavItem(item, true))}
        <button
          type="button"
          className={`mobile-nav-btn ${moreActive ? 'active' : ''}`}
          onClick={() => setMobileDrawerOpen((open) => !open)}
          aria-expanded={mobileDrawerOpen}
          aria-controls="mobile-nav-drawer"
          title="展开全部菜单、主题切换与账号设置"
        >
          <LayoutGrid size={18} strokeWidth={1.8} />
          <span>更多</span>
          {outdatedOnlineCount > 0 && <span className="nav-badge">{outdatedOnlineCount}</span>}
        </button>
      </>
    );
  };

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

        <nav className="sidebar-nav-groups" aria-label="后台主导航">
          {renderDesktopNavGroups()}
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
              <span>{user.isSuperAdmin ? '超级管理员' : '管理员'}</span>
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
            <button
              type="button"
              className="icon-btn mobile-menu-btn"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="打开全部菜单"
              aria-expanded={mobileDrawerOpen}
              aria-controls="mobile-nav-drawer"
              title="打开菜单与主题设置"
            >
              <Menu size={18} />
            </button>
            <div className="mobile-brand">
              <div className="brand-mark">
                <Radio size={17} />
              </div>
              <div className="mobile-brand-text">
                <strong>{currentMeta.shortLabel}</strong>
                <span>{user.displayName}</span>
              </div>
            </div>
            <div className="page-heading">
              <span className="eyebrow">运营控制台 / {currentMeta.shortLabel}</span>
              <h1>{currentMeta.title}</h1>
              <p>{currentMeta.description}</p>
            </div>
          </div>

          <div className="topbar-actions">
            <div className="topbar-desktop-only">
              <ThemeSwitcher theme={theme} onChange={handleThemeChange} compact />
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
            </div>
            {outdatedOnlineCount > 0 && (
              <button
                type="button"
                className="status-pill offline btn-pill"
                onClick={() => selectTab('plugins')}
                title="点击前往预配置插件包下载新版发给对应员工"
              >
                <span>{outdatedOnlineCount} 待升级</span>
              </button>
            )}
            <span className={`status-pill ${wsConnected ? 'online' : 'offline'}`}>
              {wsConnected ? <Wifi size={14} /> : <WifiOff size={14} />}
              <span>{wsConnected ? `${onlineOperators.length} 在线` : '重连中'}</span>
            </span>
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
              currentUser={user}
              users={users}
              onlineOperators={onlineOperators}
              latestExtensionAppVersion={latestExtensionAppVersion}
              latestExtensionBuildId={latestExtensionBuildId}
              latestExtension={latestExtension}
              onOpenUserOverride={(uid) => {
                setFocusUserId(uid);
                setTab('remote_dispatch');
                window.requestAnimationFrame(() => window.scrollTo({ top: 0 }));
              }}
              onNotify={notify}
            />
          )}

          {tab === 'live_screen' && (
            <LiveWarRoomView
              stores={stores}
              onlineOperators={onlineOperators}
              onNotify={notify}
              onOpenInsights={() => selectTab('insights')}
            />
          )}

          {tab === 'daily_digest' && (
            <DailyDigestView
              stores={stores}
              onNotify={notify}
              onPendingCountChange={setPendingDigestCount}
              onOpenKnowledge={() => selectTab('knowledge')}
            />
          )}

          {tab === 'audio_studio' && canSeeAudioStudio && (
            <AudioScriptStudioView
              currentUser={user}
              users={users}
              stores={stores}
              onNotify={notify}
            />
          )}

          {tab === 'users' && (
            <UsersView
              currentUser={user}
              users={users}
              stores={stores}
              onlineOperators={onlineOperators}
              latestExtension={latestExtension}
              onRefresh={loadMetadata}
              onOpenUserOverride={(uid) => {
                setFocusUserId(uid);
                setTab('remote_dispatch');
                window.requestAnimationFrame(() => window.scrollTo({ top: 0 }));
              }}
              onNotify={notify}
            />
          )}

          {isRemoteConfigTab(tab) && (
            <RemoteControlView
              section={tab}
              users={users}
              onlineOperators={onlineOperators}
              initialLibrarySubTab={librarySubTabReq?.subTab}
              initialLibrarySubTabNonce={librarySubTabReq?.nonce}
              focusUserId={focusUserId}
              onClearFocusUser={() => setFocusUserId(undefined)}
              onStoresUpdated={setStores}
              onOpenDailyDigest={() => selectTab('daily_digest')}
              onNotify={notify}
            />
          )}

          {tab === 'insights' && (
            <InsightsView
              users={users}
              stores={stores}
              onNotify={notify}
              onOpenLiveScreen={() => selectTab('live_screen')}
            />
          )}

          {tab === 'plugins' && (
            <ExtensionCenterView
              currentUser={user}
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
          {renderMobileNavItems()}
        </nav>
      </div>

      {mobileDrawerOpen && (
        <div
          className="mobile-drawer-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.currentTarget === e.target) setMobileDrawerOpen(false);
          }}
        >
          <div
            id="mobile-nav-drawer"
            className="mobile-drawer-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="后台全部功能菜单"
          >
            <div className="mobile-drawer-head">
              <div className="sidebar-brand" style={{ borderBottom: 0, padding: 0 }}>
                <div className="brand-mark">
                  <Radio size={18} strokeWidth={2} />
                </div>
                <div>
                  <strong>直播中控</strong>
                  <span>云端运营后台</span>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn mobile-drawer-close"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="关闭菜单"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mobile-drawer-status">
              <div className={`sidebar-status ${wsConnected ? 'online' : 'offline'}`}>
                <span className="status-dot" />
                <div>
                  <strong>{wsConnected ? '实时通道已连接' : '正在重连实时通道'}</strong>
                  <span>
                    {onlineOperators.length} 位中控在线
                    {latestExtensionAppVersion ? ` · 插件 v${latestExtensionAppVersion}` : ''}
                  </span>
                </div>
              </div>
            </div>

            <nav className="mobile-drawer-nav" aria-label="移动端完整菜单">
              {renderDesktopNavGroups()}
            </nav>

            <div className="mobile-drawer-theme">
              <span className="muted">界面主题切换</span>
              <ThemeSwitcher theme={theme} onChange={handleThemeChange} />
            </div>

            <div className="mobile-drawer-foot">
              <div className="sidebar-user" style={{ width: '100%' }}>
                <div className="avatar">{user.displayName.slice(0, 1)}</div>
                <div className="sidebar-user-meta">
                  <strong>{user.displayName}</strong>
                  <span>{user.isSuperAdmin ? '超级管理员' : '管理员'}</span>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    setPwdModalOpen(true);
                  }}
                  title="修改密码"
                  aria-label="修改密码"
                >
                  <KeyRound size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn danger"
                  onClick={() => {
                    setMobileDrawerOpen(false);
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
          </div>
        </div>
      )}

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
                    if (res.token) setStoredToken(res.token);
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
