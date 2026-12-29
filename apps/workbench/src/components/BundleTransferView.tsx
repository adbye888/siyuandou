import React, { useMemo, useState } from 'react';
import {
  ALL_BUNDLE_SECTION_KEYS,
  CONFIG_BUNDLE_SECTIONS,
  parseConfigBundle,
  previewConfigBundleImport,
  type AssistantStateBundle,
  type ConfigBundleImportMode,
  type ConfigBundleSectionKey,
} from '@douyin-assistant/shared';
import { api } from '../api';

interface BundleTransferViewProps {
  state: AssistantStateBundle;
  onApplyState: (next: AssistantStateBundle) => void;
  onNotify: (msg: string, err?: boolean) => void;
}

export function BundleTransferView({ state, onApplyState, onNotify }: BundleTransferViewProps) {
  const [exportSections, setExportSections] = useState<ConfigBundleSectionKey[]>([
    'faqs',
    'products',
    'knowledgeDocs',
    'warmups',
    'scripts',
  ]);
  const [includeApiKeys, setIncludeApiKeys] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [rawImportText, setRawImportText] = useState('');
  const [importMode, setImportMode] = useState<ConfigBundleImportMode>('merge');
  const [preserveLocalKeys, setPreserveLocalKeys] = useState(true);
  const [selectedImportSections, setSelectedImportSections] = useState<
    ConfigBundleSectionKey[] | null
  >(null);
  const [importing, setImporting] = useState(false);

  const parsedResult = useMemo(() => {
    if (!rawImportText.trim()) return null;
    return parseConfigBundle(rawImportText);
  }, [rawImportText]);

  const effectiveImportSections = useMemo(() => {
    if (!parsedResult || !parsedResult.ok) return [];
    if (selectedImportSections === null) {
      return parsedResult.bundle.sections;
    }
    return selectedImportSections.filter((s) => parsedResult.bundle.sections.includes(s));
  }, [parsedResult, selectedImportSections]);

  const previewSummary = useMemo(() => {
    if (!parsedResult || !parsedResult.ok || effectiveImportSections.length === 0) return null;
    return previewConfigBundleImport(state, parsedResult.bundle, {
      mode: importMode,
      selectedSections: effectiveImportSections,
    });
  }, [state, parsedResult, importMode, effectiveImportSections]);

  const toggleExportSection = (key: ConfigBundleSectionKey) => {
    setExportSections((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleExport = async () => {
    if (exportSections.length === 0) {
      onNotify('请至少勾选一个要导出的模块', true);
      return;
    }
    setExporting(true);
    try {
      const res = await api.exportBundle(exportSections, includeApiKeys);
      if (res.ok && res.bundle) {
        const blob = new Blob([JSON.stringify(res.bundle, null, 2)], {
          type: 'application/json;charset=utf-8',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const suffix =
          exportSections.length === ALL_BUNDLE_SECTION_KEYS.length ? 'full' : `partial-${exportSections.length}`;
        a.download = `jjzl-config-${suffix}-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        onNotify(
          `已导出 ${exportSections.length} 个模块的配置包${includeApiKeys ? '（含 API Key）' : '（已脱敏）'}`,
        );
      } else {
        onNotify('导出配置包失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? `导出配置包失败：${err.message}` : '导出配置包失败', true);
    } finally {
      setExporting(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!parsedResult || !parsedResult.ok) {
      onNotify(parsedResult?.error || '请先输入或上传有效的配置包', true);
      return;
    }
    if (effectiveImportSections.length === 0) {
      onNotify('请至少勾选一个导入模块', true);
      return;
    }
    setImporting(true);
    try {
      const res = await api.importBundle({
        bundle: parsedResult.bundle,
        mode: importMode,
        selectedSections: effectiveImportSections,
        preserveLocalApiKeys: preserveLocalKeys,
      });
      if (res.ok && res.state && res.summary) {
        onApplyState(res.state);
        setRawImportText('');
        setSelectedImportSections(null);
        onNotify(
          `配置包导入成功（${importMode === 'merge' ? '增量合并' : '全量覆盖'}）：新增 ${res.summary.totalAdded} 条 · 更新 ${res.summary.totalUpdated} 项`,
        );
      } else {
        onNotify(res.error || '导入失败', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? `导入失败：${err.message}` : '导入失败', true);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Export Card */}
      <div className="card">
        <div className="between" style={{ flexWrap: 'wrap' }}>
          <strong>1. 独立或整体打包导出配置（方便发给其他中控电脑快速配置）</strong>
          <div className="row wrap">
            <button
              className="btn"
              onClick={() =>
                setExportSections(['faqs', 'products', 'knowledgeDocs', 'warmups', 'scripts'])
              }
            >
              仅话术与知识库
            </button>
            <button
              className="btn"
              onClick={() => setExportSections(['llmPrompts', 'llmProviders'])}
            >
              仅 AI 提示词与模型
            </button>
            <button
              className="btn"
              onClick={() =>
                setExportSections(['filterConfig', 'idleWarmupConfig', 'streamKeepaliveConfig', 'reminders'])
              }
            >
              仅屏蔽/暖场/保活配置
            </button>
            <button
              className="btn primary"
              onClick={() => setExportSections([...ALL_BUNDLE_SECTION_KEYS])}
            >
              全量一键打包
            </button>
          </div>
        </div>

        <div className="grid-3" style={{ flex: 'none' }}>
          {CONFIG_BUNDLE_SECTIONS.map((sec) => {
            const checked = exportSections.includes(sec.key);
            return (
              <label key={sec.key} className="subbox" style={{ cursor: 'pointer' }}>
                <div className="row">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleExportSection(sec.key)}
                  />
                  <strong>{sec.label}</strong>
                  <span className="tag">{sec.group}</span>
                </div>
                <div className="muted">{sec.description}</div>
              </label>
            );
          })}
        </div>

        <div className="between" style={{ flexWrap: 'wrap' }}>
          <label className="row">
            <input
              type="checkbox"
              checked={includeApiKeys}
              onChange={(e) => setIncludeApiKeys(e.target.checked)}
            />
            <span>包含各 AI 平台的 API Key 与授权请求头（勾选后请勿外传给外部人员）</span>
          </label>
          <button className="btn success" disabled={exporting} onClick={() => void handleExport()}>
            {exporting ? '打包中...' : `下载配置包 JSON (${exportSections.length} 项)`}
          </button>
        </div>
      </div>

      {/* Import Card */}
      <div className="card">
        <strong>2. 导入配置包（支持单模块 / 整包识别，支持「增量合并」与「全量覆盖」）</strong>
        <textarea
          className="textarea"
          style={{ minHeight: 96 }}
          placeholder="粘贴其他中控或管理员发来的配置包 JSON，或点击下方选择本地 .json 文件..."
          value={rawImportText}
          onChange={(e) => {
            setRawImportText(e.target.value);
            setSelectedImportSections(null);
          }}
        />

        <div className="row wrap">
          <input
            type="file"
            accept=".json"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                setRawImportText(await f.text());
                setSelectedImportSections(null);
              }
            }}
          />
          <select
            className="select"
            style={{ width: 250 }}
            value={importMode}
            onChange={(e) => setImportMode(e.target.value as ConfigBundleImportMode)}
          >
            <option value="merge">增量合并（去重追加新话术、保留本地已有条目）</option>
            <option value="overwrite">全量覆盖（替换选中模块内容）</option>
          </select>
          <label className="row">
            <input
              type="checkbox"
              checked={preserveLocalKeys}
              onChange={(e) => setPreserveLocalKeys(e.target.checked)}
            />
            导入 AI 接口时保留本地非空 API Key
          </label>
        </div>

        {parsedResult && !parsedResult.ok && (
          <div className="banner-toast err" style={{ margin: 0 }}>
            <span>{parsedResult.error}</span>
          </div>
        )}

        {parsedResult && parsedResult.ok && (
          <div className="subbox">
            <div className="between" style={{ flexWrap: 'wrap' }}>
              <strong>
                已识别配置包：{parsedResult.bundle.sections.length} 个模块
                {parsedResult.bundle.exportedBy ? ` · 来源：${parsedResult.bundle.exportedBy}` : ''}
                {parsedResult.bundle.sourceStoreName
                  ? ` · 源店铺：${parsedResult.bundle.sourceStoreName}`
                  : ''}
              </strong>
              <span className="muted">
                可取消勾选不需要导入的模块
              </span>
            </div>

            <div className="chip-row">
              {parsedResult.bundle.sections.map((secKey) => {
                const label =
                  CONFIG_BUNDLE_SECTIONS.find((s) => s.key === secKey)?.label || secKey;
                const active = effectiveImportSections.includes(secKey);
                return (
                  <button
                    key={secKey}
                    type="button"
                    className={`chip ${active ? 'active' : ''}`}
                    onClick={() => {
                      const baseList =
                        selectedImportSections === null
                          ? parsedResult.bundle.sections
                          : selectedImportSections;
                      const next = baseList.includes(secKey)
                        ? baseList.filter((x) => x !== secKey)
                        : [...baseList, secKey];
                      setSelectedImportSections(next);
                    }}
                  >
                    {active ? '✓ ' : ''}
                    {label}
                  </button>
                );
              })}
            </div>

            {previewSummary && (
              <table className="tbl">
                <thead>
                  <tr>
                    <th>模块</th>
                    <th>本地现有</th>
                    <th>导入包内</th>
                    <th>预计新增</th>
                    <th>预计更新</th>
                    <th>模式</th>
                  </tr>
                </thead>
                <tbody>
                  {previewSummary.previews.map((p) => (
                    <tr key={p.section}>
                      <td>
                        <strong>{p.label}</strong>
                      </td>
                      <td>{p.existingCount}</td>
                      <td>{p.incomingCount}</td>
                      <td style={{ color: '#4ade80' }}>+{p.addedCount}</td>
                      <td style={{ color: '#60a5fa' }}>{p.updatedCount}</td>
                      <td>
                        <span className={`tag ${p.mode === 'overwrite' ? 'amber' : 'ok'}`}>
                          {p.mode === 'overwrite' ? '覆盖替换' : '增量合并'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                disabled={importing || effectiveImportSections.length === 0}
                onClick={() => void handleConfirmImport()}
              >
                {importing
                  ? '正在应用配置...'
                  : `确认执行${importMode === 'merge' ? '增量合并' : '全量覆盖'}导入`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
