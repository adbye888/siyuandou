import React, { useCallback, useEffect, useState } from 'react';
import {
  ALL_BUNDLE_SECTION_KEYS,
  APP_SEMVER,
  CONFIG_BUNDLE_SECTIONS,
  type CloudExtensionPackage,
  type CloudUserPublic,
  type ConfigBundleSectionKey,
  type StoreProfile,
} from '@douyin-assistant/shared';
import { cloudAdminApi, getStoredToken } from '../api';

interface ExtensionCenterViewProps {
  users: CloudUserPublic[];
  stores: StoreProfile[];
  onNotify: (msg: string, err?: boolean) => void;
}

export function ExtensionCenterView({
  users,
  stores,
  onNotify,
}: ExtensionCenterViewProps) {
  const [packages, setPackages] = useState<CloudExtensionPackage[]>([]);
  const [extensionReady, setExtensionReady] = useState(true);
  const [extensionDistDir, setExtensionDistDir] = useState('');
  const [serverBaseUrl, setServerBaseUrl] = useState(location.origin);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [userId, setUserId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [packageName, setPackageName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState(365);
  const [sections, setSections] = useState<ConfigBundleSectionKey[]>([
    ...ALL_BUNDLE_SECTION_KEYS,
  ]);

  const loadPackages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await cloudAdminApi.getExtensionPackages();
      if (res.ok) {
        setPackages(res.packages);
        setExtensionReady(res.extensionReady);
        setExtensionDistDir(res.extensionDistDir);
        if (res.publicServerUrl) setServerBaseUrl(res.publicServerUrl);
      } else {
        onNotify('读取预登录插件包失败', true);
      }
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadPackages();
  }, [loadPackages]);

  const downloadPackage = (pkg: CloudExtensionPackage) => {
    const q = new URLSearchParams({ token: getStoredToken() });
    const a = document.createElement('a');
    a.href = `/api/admin/extension-packages/${encodeURIComponent(pkg.id)}/download?${q.toString()}`;
    a.download = `${pkg.displayName || pkg.username}-预登录插件.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleCreate = async () => {
    if (!userId) {
      onNotify('请先选择插件要绑定的员工账号', true);
      return;
    }
    setCreating(true);
    try {
      const res = await cloudAdminApi.createExtensionPackage({
        name: packageName.trim() || undefined,
        userId,
        storeId: storeId || undefined,
        sections,
        expiresInDays,
      });
      if (!res.ok || !res.package) {
        onNotify(res.error || '生成插件包失败', true);
        return;
      }
      await loadPackages();
      downloadPackage(res.package);
      onNotify(
        `已生成「${res.package.name}」并开始下载：中控解压后在 Chrome 扩展页加载即可自动登录`,
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {!extensionReady && (
        <div className="banner-toast err" style={{ margin: 0 }}>
          <span>
            服务端未找到扩展构建产物（{extensionDistDir || 'apps/extension/dist'}）。请先在服务器执行{' '}
            <code>pnpm build:ext</code> 后重新构建/重启云端服务。
          </span>
        </div>
      )}

      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <div>
            <strong>一键生成预登录浏览器插件包</strong>
            <div className="muted">
              后台会打包当前扩展、你的团队配置、指定员工激活码和服务器地址；中控第一次打开自动登录并拉取最新配置。
            </div>
          </div>
          <span className="tag q">当前应用版本 v{APP_SEMVER}</span>
        </div>

        <div className="subbox">
          <span className="muted">将写入插件的云端地址（插件会自动加入跨域访问权限）</span>
          <strong>{serverBaseUrl}</strong>
          <span className="muted">
            如后台通过域名访问，此处会自动使用当前域名；也可在服务端设置{' '}
            <code>PUBLIC_SERVER_URL</code> 固定对外地址。
          </span>
        </div>

        <div className="row wrap">
          <div style={{ minWidth: 200 }}>
            <div className="muted">绑定中控账号 *</div>
            <select
              className="select"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            >
              <option value="">请选择员工</option>
              {users.map((u) => (
                <option key={u.id} value={u.id} disabled={!u.enabled || u.isSuperAdmin}>
                  {u.displayName} ({u.username})
                  {u.isSuperAdmin ? ' · 超级管理员不可打包' : !u.enabled ? ' · 已停用' : ''}
                </option>
              ))}
            </select>
          </div>
          <div style={{ minWidth: 190 }}>
            <div className="muted">绑定店铺（可选）</div>
            <select
              className="select"
              value={storeId}
              onChange={(e) => setStoreId(e.target.value)}
            >
              <option value="">跟随账号 / 自动识别房间</option>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="muted">插件包名称（可选）</div>
            <input
              className="input"
              placeholder="如：小李-晚班-衣帽架专用插件"
              value={packageName}
              onChange={(e) => setPackageName(e.target.value)}
            />
          </div>
          <div style={{ width: 150 }}>
            <div className="muted">激活有效期（天）</div>
            <input
              className="input"
              type="number"
              min={1}
              max={3650}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(Math.max(1, Number(e.target.value) || 365))}
            />
          </div>
        </div>

        <div>
          <div className="muted" style={{ marginBottom: 6 }}>
            打包进插件的配置模块（建议全选）
          </div>
          <div className="chip-row">
            {CONFIG_BUNDLE_SECTIONS.map((section) => {
              const checked = sections.includes(section.key);
              return (
                <button
                  key={section.key}
                  type="button"
                  className={`chip ${checked ? 'active' : ''}`}
                  onClick={() =>
                    setSections((prev) =>
                      checked ? prev.filter((x) => x !== section.key) : [...prev, section.key],
                    )
                  }
                  title={section.description}
                >
                  {checked ? '✓ ' : ''}
                  {section.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button
            className="btn primary"
            disabled={creating || !extensionReady}
            onClick={() => void handleCreate()}
          >
            {creating ? '正在生成插件包...' : '一键生成并下载预登录插件包'}
          </button>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <strong>预登录插件使用方式（可直接转发给中控）</strong>
          <div className="help-step">
            <b>1</b>
            <span>接收并解压 ZIP 到固定目录，例如桌面“抖音互动助手插件”。</span>
          </div>
          <div className="help-step">
            <b>2</b>
            <span>
              Chrome 打开 <code>chrome://extensions/</code>，开启“开发者模式”，点击“加载已解压的扩展程序”，选择解压后的文件夹。
            </span>
          </div>
          <div className="help-step">
            <b>3</b>
            <span>打开已登录的抖音页面（<code>https://douyin.com</code> 或任意 <code>*.douyin.com</code> 子域名），插件会自动显示悬浮工作台与侧边栏，并完成账号激活、店铺绑定和团队配置同步。</span>
          </div>
          <div className="help-step">
            <b>4</b>
            <span>无需填写账号密码或 API Key；后台更新提示词、FAQ、暖场和模型后会自动重连下发。</span>
          </div>
          <div className="help-step">
            <b>5</b>
            <span>
              插件会自动向服务器检查新版构建。发现更新后点击“下载更新包”，解压覆盖原目录，再在浏览器扩展页点击“重新加载”。Chrome
              不允许开发者模式插件直接改写自身文件，因此下载覆盖和重载这一步必须由本机完成。
            </span>
          </div>
        </div>
        <div className="card">
          <strong>安全说明</strong>
          <div className="muted">
            每个 ZIP 内包含一个与该员工绑定的独立激活码，激活后换取正常云端登录令牌；后台停用或删除插件包会阻止后续新设备激活。
          </div>
          <div className="muted">
            请把 ZIP 私发给对应中控，不要把含激活码的压缩包发到公开群。员工离职时先停用账号，再停用其插件包。
          </div>
          <div className="muted">
            如果员工换电脑或重装浏览器，可直接重新下载该插件包，不需要再次配置 token、店铺或提示词。
          </div>
        </div>
      </div>

      <div className="card">
        <div className="between">
          <strong>已生成的插件包 ({packages.length})</strong>
          <button className="btn" onClick={() => void loadPackages()} disabled={loading}>
            {loading ? '刷新中...' : '刷新列表'}
          </button>
        </div>
        <table className="tbl">
          <thead>
            <tr>
              <th>状态</th>
              <th>插件包名称</th>
              <th>绑定账号 / 店铺</th>
              <th>配置版本</th>
              <th>下载 / 激活</th>
              <th>有效期</th>
              <th>创建信息</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {packages.map((pkg) => (
              <tr key={pkg.id}>
                <td>
                  <span className={`tag ${pkg.enabled ? 'ok' : 'danger'}`}>
                    {pkg.enabled ? '可激活' : '已停用'}
                  </span>
                </td>
                <td>
                  <strong>{pkg.name}</strong>
                  <div className="muted">已打包 {pkg.sections.length} 个配置模块</div>
                </td>
                <td>
                  <div>{pkg.displayName} ({pkg.username})</div>
                  <div className="muted">{pkg.storeName || '跟随账号/房间自动识别'}</div>
                </td>
                <td>v{pkg.configVersion}</td>
                <td>
                  下载 {pkg.downloadCount} 次 · 激活 {pkg.activationCount} 次
                  {pkg.lastActivatedAt && (
                    <div className="muted">
                      最近激活：{new Date(pkg.lastActivatedAt).toLocaleString('zh-CN')}
                    </div>
                  )}
                </td>
                <td className="muted">
                  {pkg.expiresAt ? new Date(pkg.expiresAt).toLocaleDateString('zh-CN') : '长期'}
                </td>
                <td className="muted">
                  {pkg.createdBy}
                  <div>{new Date(pkg.createdAt).toLocaleString('zh-CN')}</div>
                </td>
                <td>
                  <div className="row wrap">
                    <button
                      className="btn primary"
                      disabled={!pkg.enabled}
                      onClick={() => downloadPackage(pkg)}
                    >
                      下载 ZIP
                    </button>
                    <button
                      className="btn"
                      onClick={async () => {
                        const res = await cloudAdminApi.updateExtensionPackage(pkg.id, {
                          enabled: !pkg.enabled,
                        });
                        if (res.ok) {
                          await loadPackages();
                          onNotify(pkg.enabled ? '已停用该插件包' : '已重新启用该插件包');
                        }
                      }}
                    >
                      {pkg.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      className="btn danger"
                      onClick={async () => {
                        const res = await cloudAdminApi.deleteExtensionPackage(pkg.id);
                        if (res.ok) {
                          await loadPackages();
                          onNotify('已删除该插件包，激活码立即失效');
                        } else {
                          onNotify(res.error || '删除失败', true);
                        }
                      }}
                    >
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {packages.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  还没有生成预登录插件包。选择员工后点击上方“一键生成并下载”。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
