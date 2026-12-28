import React, { useEffect, useState } from 'react';
import {
  compareExtensionVersions,
  normalizeAdminPermissions,
  normalizeUserFeaturePermissions,
  type AdminPermissions,
  type CloudInspectPolicy,
  type CloudOnlineOperator,
  type CloudUserPublic,
  type CloudUserRole,
  type ExtensionLatestInfo,
  type StoreProfile,
  type UserFeaturePermissions,
} from '@douyin-assistant/shared';
import { cloudAdminApi } from '../api';
import { ConfirmActionModal, type ConfirmActionRequest } from './ConfirmActionModal';

interface UsersViewProps {
  currentUser: CloudUserPublic;
  users: CloudUserPublic[];
  stores: StoreProfile[];
  onlineOperators?: CloudOnlineOperator[];
  latestExtension?: ExtensionLatestInfo | null;
  onRefresh: () => Promise<void>;
  onOpenUserOverride: (userId: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
}

const DEFAULT_CREATE_ADMIN_PERMS: AdminPermissions = normalizeAdminPermissions(undefined, false);
const DEFAULT_OPERATOR_FEATURE_PERMS: UserFeaturePermissions = normalizeUserFeaturePermissions(
  undefined,
  'operator',
  false,
);

export function UsersView({
  currentUser,
  users,
  stores,
  onlineOperators = [],
  latestExtension,
  onRefresh,
  onOpenUserOverride,
  onNotify,
}: UsersViewProps) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<CloudUserRole>('operator');
  const [createPerms, setCreatePerms] = useState<AdminPermissions>(DEFAULT_CREATE_ADMIN_PERMS);
  const [createFeaturePerms, setCreateFeaturePerms] = useState<UserFeaturePermissions>(
    DEFAULT_OPERATOR_FEATURE_PERMS,
  );
  const [boundStoreId, setBoundStoreId] = useState('');
  const [notes, setNotes] = useState('');
  const [inspectPolicy, setInspectPolicy] = useState<CloudInspectPolicy>({
    douyinOnly: true,
    updatedAt: 0,
    updatedBy: 'system',
  });
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [editing, setEditing] = useState<{
    id: string;
    displayName: string;
    role: CloudUserRole;
    adminPermissions: AdminPermissions;
    featurePermissions: UserFeaturePermissions;
    enabled: boolean;
    boundStoreId: string;
    notes: string;
    newPassword: string;
  } | null>(null);

  useEffect(() => {
    void cloudAdminApi.getInspectPolicy().then((res) => {
      if (res.ok && res.policy) setInspectPolicy(res.policy);
    });
  }, []);

  const handleToggleGlobalDouyinOnly = async (nextDouyinOnly: boolean) => {
    if (!currentUser.isSuperAdmin) return;
    setSavingPolicy(true);
    try {
      const res = await cloudAdminApi.updateInspectPolicy({ douyinOnly: nextDouyinOnly });
      if (res.ok && res.policy) {
        setInspectPolicy(res.policy);
        onNotify(
          res.policy.douyinOnly
            ? '已开启全局隐私保护：巡检时仅允许查看抖音页面，其他网页自动屏蔽禁止查看'
            : '已关闭全局仅抖音限制（若子管理员仍勾选“仅限抖音页面”则继续受限）',
        );
      } else {
        onNotify(res.error || '更新隐私策略失败', true);
      }
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      onNotify('请填写账号和初始密码', true);
      return;
    }
    const effectiveRole: CloudUserRole = currentUser.isSuperAdmin ? role : 'operator';
    const res = await cloudAdminApi.createUser({
      username: username.trim(),
      displayName: displayName.trim() || username.trim(),
      password: password.trim(),
      role: effectiveRole,
      featurePermissions: createFeaturePerms,
      ...(effectiveRole === 'admin' ? { adminPermissions: createPerms } : {}),
      boundStoreId: boundStoreId || undefined,
      notes: notes.trim() || undefined,
    });
    if (res.ok) {
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRole('operator');
      setCreatePerms(DEFAULT_CREATE_ADMIN_PERMS);
      setCreateFeaturePerms(DEFAULT_OPERATOR_FEATURE_PERMS);
      setNotes('');
      await onRefresh();
      onNotify(`已添加账号「${res.user?.displayName}」，员工可在插件或工作台直接登录`);
    } else {
      onNotify(res.error || '添加失败', true);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <strong>超级管理员权限与浏览器巡检隐私策略</strong>
            <div className="muted">
              只有超级管理员可以创建/编辑管理员账号与浏览器巡检权限；开启“仅看抖音页面”后，员工打开的非抖音网页由插件端自动屏蔽画面与标签，禁止查看。
            </div>
          </div>
          <span className={`tag ${currentUser.isSuperAdmin ? 'ok' : 'amber'}`}>
            当前登录：{currentUser.isSuperAdmin ? '超级管理员（可配置管理员权限）' : '普通管理员（仅超管可修改权限）'}
          </span>
        </div>
        <div className="subbox">
          <div className="between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <label className="row" style={{ gap: 8 }}>
              <input
                type="checkbox"
                checked={inspectPolicy.douyinOnly}
                disabled={!currentUser.isSuperAdmin || savingPolicy}
                onChange={(e) => void handleToggleGlobalDouyinOnly(e.target.checked)}
              />
              <strong>全局仅允许查看抖音页面（非抖音网页插件自动屏蔽，禁止查看）</strong>
            </label>
            <span className={`tag ${inspectPolicy.douyinOnly ? 'ok' : 'amber'}`}>
              {inspectPolicy.douyinOnly ? '已启用仅看抖音保护' : '未启用全局仅抖音限制'}
            </span>
          </div>
        </div>
      </div>

      <form className="card" onSubmit={(e) => void handleCreate(e)}>
        <strong>
          {currentUser.isSuperAdmin
            ? '新增中控员工 / 管理员账号（管理员创建与权限由超级管理员控制）'
            : '新增中控员工账号（普通管理员仅可创建中控员工）'}
        </strong>
        <div className="row wrap">
          <input
            className="input"
            style={{ width: 150 }}
            placeholder="登录账号 (如 xiaoli)"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
          <input
            className="input"
            style={{ width: 150 }}
            placeholder="绑定员工姓名 (如 小李)"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
          <input
            className="input"
            style={{ width: 150 }}
            type="text"
            placeholder="初始密码 (至少4位)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <select
            className="select"
            style={{ width: 155 }}
            value={currentUser.isSuperAdmin ? role : 'operator'}
            disabled={!currentUser.isSuperAdmin}
            onChange={(e) => {
              const nextRole = e.target.value as CloudUserRole;
              setRole(nextRole);
              setCreateFeaturePerms(normalizeUserFeaturePermissions(undefined, nextRole, false));
            }}
          >
            <option value="operator">中控员工</option>
            {currentUser.isSuperAdmin && <option value="admin">管理员 (老板/运营)</option>}
          </select>
          <select
            className="select"
            style={{ width: 180 }}
            value={boundStoreId}
            onChange={(e) => setBoundStoreId(e.target.value)}
          >
            <option value="">不限默认店铺</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <input
            className="input"
            style={{ flex: 1, minWidth: 160 }}
            placeholder="备注（班次/负责类目等）"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <button className="btn primary" type="submit">
            + 添加账号
          </button>
        </div>
        <div className="subbox" style={{ marginTop: 8 }}>
          <div className="row wrap" style={{ gap: 14 }}>
            <label className="row" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={createFeaturePerms.canRecordLiveAudio}
                onChange={(e) =>
                  setCreateFeaturePerms({
                    ...createFeaturePerms,
                    canRecordLiveAudio: e.target.checked,
                  })
                }
              />
              <span>允许插件端直播间录音</span>
            </label>
            <label className="row" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={createFeaturePerms.canAutoSendAiReply}
                onChange={(e) =>
                  setCreateFeaturePerms({
                    ...createFeaturePerms,
                    canAutoSendAiReply: e.target.checked,
                  })
                }
              />
              <span>允许自动回复自动填入发送</span>
            </label>
          </div>
          {currentUser.isSuperAdmin && role === 'admin' && (
            <>
              <div className="muted" style={{ marginTop: 6, marginBottom: 4 }}>
                为该管理员授权浏览员工浏览器与后台功能权限（建议仅授权核心主管）：
              </div>
              <div className="row wrap" style={{ gap: 14 }}>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={createPerms.canInspectScreen}
                    onChange={(e) =>
                      setCreatePerms({ ...createPerms, canInspectScreen: e.target.checked })
                    }
                  />
                  <span>允许查看员工浏览器画面</span>
                </label>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={createPerms.canInspectTabs}
                    onChange={(e) =>
                      setCreatePerms({ ...createPerms, canInspectTabs: e.target.checked })
                    }
                  />
                  <span>允许查看员工网页标签</span>
                </label>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={createPerms.inspectDouyinOnly}
                    onChange={(e) =>
                      setCreatePerms({ ...createPerms, inspectDouyinOnly: e.target.checked })
                    }
                  />
                  <span>仅限查看抖音页面（屏蔽其他网页）</span>
                </label>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={createPerms.canManageAudioScripts}
                    onChange={(e) =>
                      setCreatePerms({ ...createPerms, canManageAudioScripts: e.target.checked })
                    }
                  />
                  <span>允许查看/AI拆解录音话术</span>
                </label>
                <label className="row" style={{ gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={createPerms.canManageAsrAccounts}
                    onChange={(e) =>
                      setCreatePerms({ ...createPerms, canManageAsrAccounts: e.target.checked })
                    }
                  />
                  <span>管理腾讯云ASR多账号与额度</span>
                </label>
              </div>
            </>
          )}
        </div>
      </form>

      <div className="card">
        <div className="between">
          <strong>团队账号清单 ({users.length} 人)</strong>
          <button className="btn" onClick={() => void onRefresh()}>
            刷新列表
          </button>
        </div>

        <div className="table-scroll" tabIndex={0} role="region" aria-label="团队账号清单">
          <table className="tbl">
            <thead>
              <tr>
                <th>状态</th>
              <th>员工姓名</th>
              <th>登录账号</th>
              <th>权限</th>
              <th>默认店铺</th>
              <th>最近登录</th>
              <th>备注</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const storeName =
                stores.find((s) => s.id === u.boundStoreId)?.name || '跟随团队';
              if (
                editing?.id === u.id &&
                !u.isSuperAdmin &&
                (currentUser.isSuperAdmin || u.role !== 'admin')
              ) {
                return (
                  <tr key={u.id}>
                    <td colSpan={8}>
                      <div className="subbox">
                        <div className="row wrap">
                          <label className="row">
                            <input
                              type="checkbox"
                              checked={editing.enabled}
                              onChange={(e) =>
                                setEditing({ ...editing, enabled: e.target.checked })
                              }
                            />
                            启用
                          </label>
                          <input
                            className="input"
                            style={{ width: 140 }}
                            placeholder="员工姓名"
                            value={editing.displayName}
                            onChange={(e) =>
                              setEditing({ ...editing, displayName: e.target.value })
                            }
                          />
                          <select
                            className="select"
                            style={{ width: 130 }}
                            value={editing.role}
                            disabled={!currentUser.isSuperAdmin}
                            onChange={(e) => {
                              const nextRole = e.target.value as CloudUserRole;
                              setEditing({
                                ...editing,
                                role: nextRole,
                                featurePermissions: normalizeUserFeaturePermissions(
                                  undefined,
                                  nextRole,
                                  false,
                                ),
                              });
                            }}
                          >
                            <option value="operator">中控员工</option>
                            {currentUser.isSuperAdmin && <option value="admin">管理员</option>}
                          </select>
                          <select
                            className="select"
                            style={{ width: 180 }}
                            value={editing.boundStoreId}
                            onChange={(e) =>
                              setEditing({ ...editing, boundStoreId: e.target.value })
                            }
                          >
                            <option value="">跟随团队默认</option>
                            {stores.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                          <input
                            className="input"
                            style={{ width: 150 }}
                            placeholder="重置新密码(留空不改)"
                            value={editing.newPassword}
                            onChange={(e) =>
                              setEditing({ ...editing, newPassword: e.target.value })
                            }
                          />
                          <input
                            className="input"
                            style={{ flex: 1 }}
                            placeholder="备注"
                            value={editing.notes}
                            onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                          />
                          <button
                            className="btn primary"
                            onClick={async () => {
                              const res = await cloudAdminApi.updateUser(u.id, {
                                displayName: editing.displayName,
                                ...(currentUser.isSuperAdmin ? { role: editing.role } : {}),
                                ...(currentUser.isSuperAdmin && editing.role === 'admin'
                                  ? { adminPermissions: editing.adminPermissions }
                                  : {}),
                                featurePermissions: editing.featurePermissions,
                                enabled: editing.enabled,
                                boundStoreId: editing.boundStoreId || null,
                                notes: editing.notes,
                                ...(editing.newPassword.trim()
                                  ? { password: editing.newPassword.trim() }
                                  : {}),
                              });
                              if (res.ok) {
                                setEditing(null);
                                await onRefresh();
                                onNotify('员工与权限信息已更新');
                              } else {
                                onNotify(res.error || '更新失败', true);
                              }
                            }}
                          >
                            保存
                          </button>
                          <button className="btn" onClick={() => setEditing(null)}>
                            取消
                          </button>
                        </div>
                        <div className="row wrap" style={{ marginTop: 8, gap: 14 }}>
                          <span className="muted">员工功能权限：</span>
                          <label className="row" style={{ gap: 6 }}>
                            <input
                              type="checkbox"
                              checked={editing.featurePermissions.canRecordLiveAudio}
                              onChange={(e) =>
                                setEditing({
                                  ...editing,
                                  featurePermissions: {
                                    ...editing.featurePermissions,
                                    canRecordLiveAudio: e.target.checked,
                                  },
                                })
                              }
                            />
                            <span>允许插件端直播间录音</span>
                          </label>
                          <label className="row" style={{ gap: 6 }}>
                            <input
                              type="checkbox"
                              checked={editing.featurePermissions.canAutoSendAiReply}
                              onChange={(e) =>
                                setEditing({
                                  ...editing,
                                  featurePermissions: {
                                    ...editing.featurePermissions,
                                    canAutoSendAiReply: e.target.checked,
                                  },
                                })
                              }
                            />
                            <span>允许自动回复自动填入发送</span>
                          </label>
                        </div>
                        {currentUser.isSuperAdmin && editing.role === 'admin' && (
                          <div className="row wrap" style={{ marginTop: 8, gap: 14 }}>
                            <span className="muted">管理员权限：</span>
                            <label className="row" style={{ gap: 6 }}>
                              <input
                                type="checkbox"
                                checked={editing.adminPermissions.canInspectScreen}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    adminPermissions: {
                                      ...editing.adminPermissions,
                                      canInspectScreen: e.target.checked,
                                    },
                                  })
                                }
                              />
                              <span>允许查看员工浏览器画面</span>
                            </label>
                            <label className="row" style={{ gap: 6 }}>
                              <input
                                type="checkbox"
                                checked={editing.adminPermissions.canInspectTabs}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    adminPermissions: {
                                      ...editing.adminPermissions,
                                      canInspectTabs: e.target.checked,
                                    },
                                  })
                                }
                              />
                              <span>允许查看员工网页标签</span>
                            </label>
                            <label className="row" style={{ gap: 6 }}>
                              <input
                                type="checkbox"
                                checked={editing.adminPermissions.inspectDouyinOnly}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    adminPermissions: {
                                      ...editing.adminPermissions,
                                      inspectDouyinOnly: e.target.checked,
                                    },
                                  })
                                }
                              />
                              <span>仅限查看抖音页面（屏蔽非抖音网页）</span>
                            </label>
                            <label className="row" style={{ gap: 6 }}>
                              <input
                                type="checkbox"
                                checked={editing.adminPermissions.canManageAudioScripts}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    adminPermissions: {
                                      ...editing.adminPermissions,
                                      canManageAudioScripts: e.target.checked,
                                    },
                                  })
                                }
                              />
                              <span>允许查看/AI拆解录音话术</span>
                            </label>
                            <label className="row" style={{ gap: 6 }}>
                              <input
                                type="checkbox"
                                checked={editing.adminPermissions.canManageAsrAccounts}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    adminPermissions: {
                                      ...editing.adminPermissions,
                                      canManageAsrAccounts: e.target.checked,
                                    },
                                  })
                                }
                              />
                              <span>管理腾讯云ASR多账号与额度</span>
                            </label>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              }
              const userPerms =
                u.role === 'admin'
                  ? normalizeAdminPermissions(u.adminPermissions, u.isSuperAdmin)
                  : null;
              const userFeaturePerms = normalizeUserFeaturePermissions(
                u.featurePermissions,
                u.role,
                u.isSuperAdmin,
              );
              const canEditRow =
                !u.isSuperAdmin && (currentUser.isSuperAdmin || u.role !== 'admin');
              return (
                <tr key={u.id}>
                  <td>
                    <span className={`tag ${u.enabled ? 'ok' : 'danger'}`}>
                      {u.enabled ? '启用' : '停用'}
                    </span>
                  </td>
                  <td>
                    <strong>{u.displayName}</strong>
                    {(() => {
                      const online = onlineOperators.find((op) => op.userId === u.id);
                      if (!online) return null;
                      const comp = compareExtensionVersions({
                        clientType: online.clientType,
                        clientAppVersion: online.appVersion,
                        clientBuildId: online.buildId,
                        latest: latestExtension,
                      });
                      return (
                        <div className="row wrap" style={{ marginTop: 4, gap: 4 }}>
                          <span className={`tag ${comp.isOutdated ? 'amber' : 'ok'}`}>
                            在线 · {online.appVersion && online.appVersion !== 'unknown' ? `v${online.appVersion}` : '旧版'} · {comp.label}
                          </span>
                        </div>
                      );
                    })()}
                  </td>
                  <td>{u.username}</td>
                  <td>
                    <div className="row wrap" style={{ gap: 4 }}>
                      <span className={`tag ${u.role === 'admin' ? 'amber' : 'q'}`}>
                        {u.isSuperAdmin ? '超级管理员' : u.role === 'admin' ? '管理员' : '中控员工'}
                      </span>
                      {u.isSuperAdmin && (
                        <>
                          <span className="tag ok">全部权限</span>
                          <span className={`tag ${inspectPolicy.douyinOnly ? 'ok' : 'amber'}`}>
                            {inspectPolicy.douyinOnly ? '全局仅看抖音' : '允许全部网页'}
                          </span>
                        </>
                      )}
                      {!u.isSuperAdmin && (
                        <>
                          <span className={`tag ${userFeaturePerms.canRecordLiveAudio ? 'ok' : ''}`}>
                            {userFeaturePerms.canRecordLiveAudio ? '可录音' : '禁录音'}
                          </span>
                          <span className={`tag ${userFeaturePerms.canAutoSendAiReply ? 'ok' : ''}`}>
                            {userFeaturePerms.canAutoSendAiReply ? '可自动发答疑' : '答疑仅填入'}
                          </span>
                        </>
                      )}
                      {!u.isSuperAdmin && userPerms && (
                        <>
                          <span className={`tag ${userPerms.canInspectScreen ? 'ok' : ''}`}>
                            {userPerms.canInspectScreen ? '可看画面' : '禁看画面'}
                          </span>
                          <span className={`tag ${userPerms.canInspectTabs ? 'ok' : ''}`}>
                            {userPerms.canInspectTabs ? '可看标签' : '禁看标签'}
                          </span>
                          {userPerms.inspectDouyinOnly && (
                            <span className="tag q">仅限抖音页</span>
                          )}
                          <span className={`tag ${userPerms.canManageAudioScripts ? 'ok' : ''}`}>
                            {userPerms.canManageAudioScripts ? '可AI拆解' : '禁AI拆解'}
                          </span>
                          <span className={`tag ${userPerms.canManageAsrAccounts ? 'amber' : ''}`}>
                            {userPerms.canManageAsrAccounts ? '可管ASR' : '禁管ASR'}
                          </span>
                        </>
                      )}
                    </div>
                  </td>
                  <td>{storeName}</td>
                  <td className="muted">
                    {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '尚未登录'}
                  </td>
                  <td className="muted">{u.notes || '-'}</td>
                  <td>
                    {u.isSuperAdmin ? (
                      <div className="super-admin-lock">
                        <span className="tag amber">受保护</span>
                        <span className="muted">
                          不可编辑、停用、重置密码或删除；本人可在右上角“修改密码”。
                        </span>
                      </div>
                    ) : !canEditRow ? (
                      <span className="muted">仅超级管理员可编辑管理员权限</span>
                    ) : (
                      <div className="row wrap">
                        <button
                          className="btn"
                          onClick={() =>
                            setEditing({
                              id: u.id,
                              displayName: u.displayName,
                              role: u.role,
                              adminPermissions: normalizeAdminPermissions(u.adminPermissions, false),
                              featurePermissions: normalizeUserFeaturePermissions(
                                u.featurePermissions,
                                u.role,
                                false,
                              ),
                              enabled: u.enabled,
                              boundStoreId: u.boundStoreId || '',
                              notes: u.notes || '',
                              newPassword: '',
                            })
                          }
                        >
                          {u.role === 'admin' ? '编辑/设权限' : '编辑/改密'}
                        </button>
                        <button
                          className="btn primary"
                          onClick={() => onOpenUserOverride(u.id)}
                        >
                          远程独立配置
                        </button>
                        <button
                          className="btn danger"
                          onClick={() => {
                            setConfirmRequest({
                              title: `确认删除账号「${u.displayName}」？`,
                              subtitle: '高风险操作 · 删除后不可恢复',
                              warning: `即将永久删除登录账号「${u.username}」（${u.displayName}），该账号将立即被强制下线且无法继续登录。`,
                              details: [
                                `账号角色：${u.role === 'admin' ? '管理员' : '中控员工'}`,
                                '该账号的远程独立覆盖配置也会一并清除',
                                '如仅临时停用，建议优先在「编辑」中取消勾选“启用”',
                              ],
                              ackLabel: `我已确认要永久删除账号 ${u.displayName} (${u.username})`,
                              confirmLabel: '确认删除账号',
                              onConfirm: async () => {
                                setConfirmBusy(true);
                                try {
                                  const res = await cloudAdminApi.deleteUser(u.id);
                                  if (res.ok) {
                                    await onRefresh();
                                    onNotify(`已删除账号 ${u.displayName}`);
                                  } else {
                                    onNotify(res.error || '删除失败', true);
                                  }
                                } finally {
                                  setConfirmBusy(false);
                                }
                              },
                            });
                          }}
                        >
                          删除
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>
      <ConfirmActionModal
        request={confirmRequest}
        busy={confirmBusy}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}
