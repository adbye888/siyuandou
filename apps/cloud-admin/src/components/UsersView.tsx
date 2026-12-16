import React, { useState } from 'react';
import {
  compareExtensionVersions,
  type CloudOnlineOperator,
  type CloudUserPublic,
  type CloudUserRole,
  type ExtensionLatestInfo,
  type StoreProfile,
} from '@douyin-assistant/shared';
import { cloudAdminApi } from '../api';

interface UsersViewProps {
  users: CloudUserPublic[];
  stores: StoreProfile[];
  onlineOperators?: CloudOnlineOperator[];
  latestExtension?: ExtensionLatestInfo | null;
  onRefresh: () => Promise<void>;
  onOpenUserOverride: (userId: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
}

export function UsersView({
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
  const [boundStoreId, setBoundStoreId] = useState('');
  const [notes, setNotes] = useState('');

  const [editing, setEditing] = useState<{
    id: string;
    displayName: string;
    role: CloudUserRole;
    enabled: boolean;
    boundStoreId: string;
    notes: string;
    newPassword: string;
  } | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      onNotify('请填写账号和初始密码', true);
      return;
    }
    const res = await cloudAdminApi.createUser({
      username: username.trim(),
      displayName: displayName.trim() || username.trim(),
      password: password.trim(),
      role,
      boundStoreId: boundStoreId || undefined,
      notes: notes.trim() || undefined,
    });
    if (res.ok) {
      setUsername('');
      setDisplayName('');
      setPassword('');
      setNotes('');
      await onRefresh();
      onNotify(`已添加账号「${res.user?.displayName}」，员工可在插件或工作台直接登录`);
    } else {
      onNotify(res.error || '添加失败', true);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <form className="card" onSubmit={(e) => void handleCreate(e)}>
        <strong>新增中控员工 / 管理员账号（绑定员工真实姓名与负责店铺）</strong>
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
            style={{ width: 140 }}
            value={role}
            onChange={(e) => setRole(e.target.value as CloudUserRole)}
          >
            <option value="operator">中控员工</option>
            <option value="admin">管理员 (老板/运营)</option>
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
      </form>

      <div className="card">
        <div className="between">
          <strong>团队账号清单 ({users.length} 人)</strong>
          <button className="btn" onClick={() => void onRefresh()}>
            刷新列表
          </button>
        </div>

        <table className="tbl">
          <thead>
            <tr>
              <th>状态</th>
              <th>员工姓名</th>
              <th>登录账号</th>
              <th>角色</th>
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
              if (editing?.id === u.id && !u.isSuperAdmin) {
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
                            onChange={(e) =>
                              setEditing({ ...editing, role: e.target.value as CloudUserRole })
                            }
                          >
                            <option value="operator">中控员工</option>
                            <option value="admin">管理员</option>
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
                                role: editing.role,
                                enabled: editing.enabled,
                                boundStoreId: editing.boundStoreId || undefined,
                                notes: editing.notes,
                                ...(editing.newPassword.trim()
                                  ? { password: editing.newPassword.trim() }
                                  : {}),
                              });
                              if (res.ok) {
                                setEditing(null);
                                await onRefresh();
                                onNotify('员工信息已更新');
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
                      </div>
                    </td>
                  </tr>
                );
              }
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
                    <span className={`tag ${u.role === 'admin' ? 'amber' : 'q'}`}>
                      {u.isSuperAdmin ? '超级管理员' : u.role === 'admin' ? '管理员' : '中控员工'}
                    </span>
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
                    ) : (
                      <div className="row wrap">
                        <button
                          className="btn"
                          onClick={() =>
                            setEditing({
                              id: u.id,
                              displayName: u.displayName,
                              role: u.role,
                              enabled: u.enabled,
                              boundStoreId: u.boundStoreId || '',
                              notes: u.notes || '',
                              newPassword: '',
                            })
                          }
                        >
                          编辑/改密
                        </button>
                        <button
                          className="btn primary"
                          onClick={() => onOpenUserOverride(u.id)}
                        >
                          远程独立配置
                        </button>
                        <button
                          className="btn danger"
                          onClick={async () => {
                            const res = await cloudAdminApi.deleteUser(u.id);
                            if (res.ok) {
                              await onRefresh();
                              onNotify(`已删除账号 ${u.displayName}`);
                            } else {
                              onNotify(res.error || '删除失败', true);
                            }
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
  );
}
