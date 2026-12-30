/// <reference types="node" />
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  createDefaultStateBundle,
  normalizeLiveAutomationConfig,
  normalizeLiveAutomationLocalRuntime,
} from '@douyin-assistant/shared';
import { createDefaultRecordingState } from '../background/audio-recording-controller.js';
import { AudioRecorderCard } from './AudioRecorderCard.js';
import { AutoExplainPanel } from './AutoExplainPanel.js';
import { LiveAutomationPanel } from './LiveAutomationPanel.js';
import { LiveConsoleTopStrip } from './LiveConsoleTopStrip.js';
import { LiveDataPanel } from './LiveDataPanel.js';
import { SidePanelErrorBoundary } from './SidePanelErrorBoundary.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '../../../..');

const HOOK_NAME_RE = /^use[A-Z]/;

export interface HookOrderViolation {
  filePath: string;
  line: number;
  column: number;
  hookName: string;
  reason: string;
}

function getHookCallName(node: ts.CallExpression): string | null {
  const expr = node.expression;
  if (ts.isIdentifier(expr) && HOOK_NAME_RE.test(expr.text)) {
    return expr.text;
  }
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'React' &&
    HOOK_NAME_RE.test(expr.name.text)
  ) {
    return `React.${expr.name.text}`;
  }
  return null;
}

function isNestedScopeNode(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isClassExpression(node)
  );
}

function isShortCircuitLogicalOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

function getScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

export function findReactHookOrderViolations(
  sourceText: string,
  filePath: string,
): HookOrderViolation[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath),
  );
  const violations: HookOrderViolation[] = [];

  const getLineCol = (pos: number): { line: number; column: number } => {
    const lc = sourceFile.getLineAndCharacterOfPosition(pos);
    return { line: lc.line + 1, column: lc.character + 1 };
  };

  interface ScopeState {
    firstReturnLine: number | null;
  }

  const analyzeFunctionBody = (body: ts.ConciseBody): void => {
    const scopeState: ScopeState = { firstReturnLine: null };

    const visitInScope = (node: ts.Node, branchReason: string | null): void => {
      if (isNestedScopeNode(node)) {
        discoverScopes(node);
        return;
      }

      if (ts.isCallExpression(node)) {
        const hookName = getHookCallName(node);
        if (hookName) {
          const { line, column } = getLineCol(node.getStart(sourceFile));
          if (branchReason) {
            violations.push({
              filePath,
              line,
              column,
              hookName,
              reason: `hook "${hookName}" called inside conditional/loop branch (${branchReason})`,
            });
          } else if (scopeState.firstReturnLine !== null) {
            violations.push({
              filePath,
              line,
              column,
              hookName,
              reason: `hook "${hookName}" called after earlier return statement at line ${scopeState.firstReturnLine}`,
            });
          }
        }
        visitInScope(node.expression, branchReason);
        for (const arg of node.arguments) {
          visitInScope(arg, branchReason);
        }
        return;
      }

      if (ts.isReturnStatement(node)) {
        if (node.expression) {
          visitInScope(node.expression, branchReason);
        }
        if (scopeState.firstReturnLine === null) {
          scopeState.firstReturnLine = getLineCol(node.getStart(sourceFile)).line;
        }
        return;
      }

      if (ts.isIfStatement(node)) {
        visitInScope(node.expression, branchReason);
        const beforeIf = scopeState.firstReturnLine;
        visitInScope(node.thenStatement, branchReason ?? 'if');
        const afterThen = scopeState.firstReturnLine;
        scopeState.firstReturnLine = beforeIf;
        if (node.elseStatement) {
          visitInScope(node.elseStatement, branchReason ?? 'if/else');
        }
        scopeState.firstReturnLine = afterThen ?? scopeState.firstReturnLine;
        return;
      }

      if (ts.isConditionalExpression(node)) {
        visitInScope(node.condition, branchReason);
        visitInScope(node.whenTrue, branchReason ?? '?:');
        visitInScope(node.whenFalse, branchReason ?? '?:');
        return;
      }

      if (ts.isSwitchStatement(node)) {
        visitInScope(node.expression, branchReason);
        const beforeSwitch = scopeState.firstReturnLine;
        let switchReturnLine: number | null = beforeSwitch;
        for (const clause of node.caseBlock.clauses) {
          scopeState.firstReturnLine = beforeSwitch;
          visitInScope(clause, branchReason ?? 'switch');
          if (switchReturnLine === null && scopeState.firstReturnLine !== null) {
            switchReturnLine = scopeState.firstReturnLine;
          }
        }
        scopeState.firstReturnLine = switchReturnLine;
        return;
      }

      if (ts.isForStatement(node)) {
        if (node.initializer) visitInScope(node.initializer, branchReason);
        if (node.condition) visitInScope(node.condition, branchReason ?? 'for');
        if (node.incrementor) visitInScope(node.incrementor, branchReason ?? 'for');
        visitInScope(node.statement, branchReason ?? 'for');
        return;
      }

      if (ts.isForInStatement(node)) {
        visitInScope(node.expression, branchReason);
        visitInScope(node.initializer, branchReason ?? 'for..in');
        visitInScope(node.statement, branchReason ?? 'for..in');
        return;
      }

      if (ts.isForOfStatement(node)) {
        visitInScope(node.expression, branchReason);
        visitInScope(node.initializer, branchReason ?? 'for..of');
        visitInScope(node.statement, branchReason ?? 'for..of');
        return;
      }

      if (ts.isWhileStatement(node)) {
        visitInScope(node.expression, branchReason ?? 'while');
        visitInScope(node.statement, branchReason ?? 'while');
        return;
      }

      if (ts.isDoStatement(node)) {
        visitInScope(node.statement, branchReason ?? 'do..while');
        visitInScope(node.expression, branchReason ?? 'do..while');
        return;
      }

      if (ts.isBinaryExpression(node) && isShortCircuitLogicalOperator(node.operatorToken.kind)) {
        visitInScope(node.left, branchReason);
        visitInScope(node.right, branchReason ?? node.operatorToken.getText(sourceFile));
        return;
      }

      ts.forEachChild(node, (child) => visitInScope(child, branchReason));
    };

    if (ts.isBlock(body)) {
      for (const stmt of body.statements) {
        visitInScope(stmt, null);
      }
    } else {
      visitInScope(body, null);
    }
  };

  const discoverScopes = (node: ts.Node): void => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isConstructorDeclaration(node)
    ) {
      for (const param of node.parameters) {
        if (param.initializer) {
          discoverScopes(param.initializer);
        }
      }
      if (node.body) {
        analyzeFunctionBody(node.body);
      }
      return;
    }
    ts.forEachChild(node, discoverScopes);
  };

  discoverScopes(sourceFile);
  return violations;
}

function collectUiSourceFiles(rootDirs: string[]): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && (entry.name.endsWith('.tsx') || entry.name.endsWith('.jsx'))) {
        files.push(fullPath);
      }
    }
  };
  for (const dir of rootDirs) {
    walk(dir);
  }
  return files.sort();
}

describe('React Hooks call order static AST check', () => {
  it('self-test: catches hooks after early return and inside conditional/loop branches while allowing valid hooks', () => {
    const sampleSource = `
      import React, { useEffect, useMemo, useState } from 'react';

      function ValidComponent({ ready }: { ready: boolean }) {
        const [count, setCount] = useState(0);
        const computed = useMemo(() => {
          if (!ready) return 0;
          return count + 1;
        }, [ready, count]);
        useEffect(() => {
          if (!ready) return;
          return () => {};
        }, [ready]);

        if (!ready) {
          return <div>loading</div>;
        }

        function NestedChild() {
          const [nested, setNested] = React.useState(false);
          return <button onClick={() => setNested(!nested)}>{String(nested)}</button>;
        }

        return <div>{computed}<NestedChild /></div>;
      }

      function BrokenAfterEarlyReturn({ loading }: { loading: boolean }) {
        const [val] = useState(1);
        if (loading) {
          return <div>loading</div>;
        }
        useEffect(() => {
          console.log(val);
        }, [val]);
        return <div>{val}</div>;
      }

      function BrokenInBranches({ flag, items }: { flag: boolean; items: number[] }) {
        if (flag) {
          React.useEffect(() => {}, []);
        }
        const x = flag ? useState(0) : null;
        const y = flag && useMemo(() => 1, []);
        for (const item of items) {
          useRef(item);
        }
        return <div>{String(Boolean(x || y))}</div>;
      }
    `;

    const violations = findReactHookOrderViolations(sampleSource, 'sample.tsx');
    expect(violations).toHaveLength(5);
    expect(violations[0]).toMatchObject({
      hookName: 'useEffect',
      reason: expect.stringContaining('after earlier return statement'),
    });
    expect(violations[1]).toMatchObject({
      hookName: 'React.useEffect',
      reason: expect.stringContaining('conditional/loop branch (if)'),
    });
    expect(violations[2]).toMatchObject({
      hookName: 'useState',
      reason: expect.stringContaining('conditional/loop branch (?:)'),
    });
    expect(violations[3]).toMatchObject({
      hookName: 'useMemo',
      reason: expect.stringContaining('conditional/loop branch (&&)'),
    });
    expect(violations[4]).toMatchObject({
      hookName: 'useRef',
      reason: expect.stringContaining('conditional/loop branch (for..of)'),
    });
  });

  it('has zero hook-order violations across extension, workbench, and cloud-admin TSX/JSX files', () => {
    const targetDirs = [
      resolve(REPO_ROOT, 'apps/extension/src'),
      resolve(REPO_ROOT, 'apps/workbench/src'),
      resolve(REPO_ROOT, 'apps/cloud-admin/src'),
    ];
    const files = collectUiSourceFiles(targetDirs);
    expect(files.length).toBeGreaterThan(0);

    const allViolations: HookOrderViolation[] = [];
    for (const fullPath of files) {
      const relPath = relative(REPO_ROOT, fullPath).replace(/\\/g, '/');
      const sourceText = readFileSync(fullPath, 'utf8');
      allViolations.push(...findReactHookOrderViolations(sourceText, relPath));
    }

    const formatted = allViolations.map(
      (v) => `${v.filePath}:${v.line}:${v.column} — ${v.reason}`,
    );
    expect(formatted).toEqual([]);
  });
});

describe('Sidepanel sub-components initial render smoke tests', () => {
  it('smoke-renders LiveConsoleTopStrip, LiveDataPanel, LiveAutomationPanel, AutoExplainPanel, and AudioRecorderCard without throwing', () => {
    const bundle = createDefaultStateBundle();
    const autoConfig = normalizeLiveAutomationConfig(bundle.liveAutomationConfig);
    const localRuntime = normalizeLiveAutomationLocalRuntime(null);
    const recordingState = createDefaultRecordingState();
    const noop = () => {};
    const noopAsync = async () => {};

    const topStripHtml = renderToStaticMarkup(
      React.createElement(LiveConsoleTopStrip, {
        data: null,
        autoSnap: null,
        activeConsoleTab: 'data',
        onSelectTab: noop,
        onToggleModule: noop,
      }),
    );
    expect(topStripHtml.length).toBeGreaterThan(0);

    const dataPanelHtml = renderToStaticMarkup(
      React.createElement(LiveDataPanel, {
        data: null,
        products: [],
        config: autoConfig.dataPanel,
        roomId: '',
        onUpdateDataPanelConfig: noop,
        onOpenScreen: noop,
        onRefreshNow: noop,
        onManualExplain: noop,
      }),
    );
    expect(dataPanelHtml.length).toBeGreaterThan(0);

    // Verify payUsersSource badge tooltip for live_control_est, qianchuan_est, live_control_exact, compass, plus roi2Diverged / roi2FallbackMetrics
    const payUsersConfig = {
      ...autoConfig.dataPanel,
      primaryMetric: 'pay_users' as const,
      secondaryMetrics: ['pay_users' as const],
    };
    const makeScreenData = (
      payUsersSource:
        | 'compass'
        | 'live_control_exact'
        | 'qianchuan_exact'
        | 'live_control_est'
        | 'qianchuan_est',
    ) => ({
      roomId: '7724153917747055387',
      metrics: { pay_users: 14, gmv: 39800 },
      onlineTrend: [],
      trafficChannels: [],
      channelSource: 'none' as const,
      sources: {
        compassTabOpen: payUsersSource === 'compass',
        qianchuanConnected: true,
        payUsersSource,
      },
      updatedAt: 1000,
    });

    const liveControlExactHtml = renderToStaticMarkup(
      React.createElement(LiveDataPanel, {
        data: makeScreenData('live_control_exact'),
        products: [],
        config: payUsersConfig,
        roomId: '7724153917747055387',
        onUpdateDataPanelConfig: noop,
        onOpenScreen: noop,
        onRefreshNow: noop,
        onManualExplain: noop,
      }),
    );
    expect(liveControlExactHtml).not.toContain('zkb-est-tag');

    const roi2DivergedHtml = renderToStaticMarkup(
      React.createElement(LiveDataPanel, {
        data: {
          roomId: '7724525201890757402',
          metrics: {
            exposure_count: 6300,
            gpm: 18200,
            pay_users: 19,
            gmv: 53601.56,
          },
          onlineTrend: [],
          trafficChannels: [],
          channelSource: 'qianchuan_primary' as const,
          qianchuanFunnel: {
            exposureCount: 6300,
            exposureWatchRatePct: 6.5,
            watchCount: 412,
            productClickCount: 95,
            productClickRatePct: 23.06,
            clickPayRatePct: 3.1,
            payOrderCount: 4,
          },
          sources: {
            compassTabOpen: false,
            qianchuanConnected: true,
            payUsersSource: 'live_control_exact' as const,
            roi2Diverged: true,
            roi2FallbackMetrics: ['exposure_count' as const, 'gpm' as const],
          },
          updatedAt: 2000,
        },
        products: [],
        config: {
          ...autoConfig.dataPanel,
          primaryMetric: 'exposure_count' as const,
          secondaryMetrics: ['gpm' as const, 'refund_amt' as const, 'pay_users' as const],
          defaultDetailTab: 'qianchuan' as const,
        },
        roomId: '7724525201890757402',
        onUpdateDataPanelConfig: noop,
        onOpenScreen: noop,
        onRefreshNow: noop,
        onManualExplain: noop,
      }),
    );
    expect(roi2DivergedHtml).not.toContain('zkb-est-tag');
    expect(roi2DivergedHtml).toContain('zkb-roi2-tag');
    expect(roi2DivergedHtml).toContain('zkb-qc-scope-note');
    expect(roi2DivergedHtml).toContain('千川全域投放期漏斗');
    expect(roi2DivergedHtml).toContain('zkb-compass-unlock-btn');
    expect(roi2DivergedHtml).toContain('挂罗盘');
    expect(roi2DivergedHtml).toContain(
      '退款金额/退款率需后台挂罗盘大屏签名采集，点击「挂罗盘」一键开启',
    );

    const liveControlEstHtml = renderToStaticMarkup(
      React.createElement(LiveDataPanel, {
        data: makeScreenData('live_control_est'),
        products: [],
        config: payUsersConfig,
        roomId: '7724153917747055387',
        onUpdateDataPanelConfig: noop,
        onOpenScreen: noop,
        onRefreshNow: noop,
        onManualExplain: noop,
      }),
    );
    expect(liveControlEstHtml).toContain('zkb-est-tag');
    expect(liveControlEstHtml).toContain(
      '由中控台累计 GMV ÷ UV价值 × 观看成交率实时推算（随中控台自动更新）；点击底部「后台挂罗盘大屏」可获取罗盘精确值',
    );

    const qianchuanEstHtml = renderToStaticMarkup(
      React.createElement(LiveDataPanel, {
        data: makeScreenData('qianchuan_est'),
        products: [],
        config: payUsersConfig,
        roomId: '7724153917747055387',
        onUpdateDataPanelConfig: noop,
        onOpenScreen: noop,
        onRefreshNow: noop,
        onManualExplain: noop,
      }),
    );
    expect(qianchuanEstHtml).toContain('zkb-est-tag');
    expect(qianchuanEstHtml).toContain(
      '由千川观看人数 × 观转率推算（全域停投时可能暂停更新）；点击底部「后台挂罗盘大屏」可获取罗盘精确值',
    );

    const compassHtml = renderToStaticMarkup(
      React.createElement(LiveDataPanel, {
        data: makeScreenData('compass'),
        products: [],
        config: payUsersConfig,
        roomId: '7724153917747055387',
        onUpdateDataPanelConfig: noop,
        onOpenScreen: noop,
        onRefreshNow: noop,
        onManualExplain: noop,
      }),
    );
    expect(compassHtml).not.toContain('zkb-est-tag');

    const automationPanelHtml = renderToStaticMarkup(
      React.createElement(LiveAutomationPanel, {
        config: autoConfig,
        runtime: localRuntime,
        snap: null,
        products: [],
        cloudStatus: null,
        onDispatchCmd: async () => true,
        onSaveConfigPatch: noopAsync,
        onSaveLocalCommentGroups: noopAsync,
        onOpenCloudAdminAutomation: noop,
      }),
    );
    expect(automationPanelHtml.length).toBeGreaterThan(0);

    const automationPanelCloudOverrideHtml = renderToStaticMarkup(
      React.createElement(LiveAutomationPanel, {
        config: normalizeLiveAutomationConfig({
          ...autoConfig,
          commentGroups: [
            { id: 'cloud_g1', name: '云端组1', items: ['云端话术1'], updatedAt: 100 },
            { id: 'cloud_g2', name: '云端组2', items: ['云端话术2'], updatedAt: 100 },
          ],
        }),
        runtime: {
          ...localRuntime,
          localCommentGroupsOverride: {
            baseCloudVersion: 1,
            groups: [{ id: 'local_g1', name: '本机临时组', items: ['本机话术'], updatedAt: 200 }],
          },
        },
        snap: null,
        products: [],
        cloudStatus: {
          enabled: true,
          loggedIn: true,
          connected: true,
          serverUrl: 'https://cloud.example.com',
          appliedConfigVersion: 1,
          pendingEventsCount: 0,
        },
        onDispatchCmd: async () => true,
        onSaveConfigPatch: noopAsync,
        onSaveLocalCommentGroups: noopAsync,
        onOpenCloudAdminAutomation: noop,
        onSyncCloudNow: noopAsync,
      }),
    );
    expect(automationPanelCloudOverrideHtml).toContain('同步云端');
    expect(automationPanelCloudOverrideHtml).toContain(
      '当前使用本机临时发评组（云端有 2 组）；点「恢复云端默认」可完全切回云端配置',
    );

    const autoExplainHtml = renderToStaticMarkup(
      React.createElement(AutoExplainPanel, {
        snap: null,
        products: [],
        nowTick: Date.now(),
        onCommand: noop,
      }),
    );
    expect(autoExplainHtml.length).toBeGreaterThan(0);

    const audioRecorderHtml = renderToStaticMarkup(
      React.createElement(AudioRecorderCard, {
        recordingState,
        cloudStatus: null,
        stores: bundle.stores,
        activeStoreId: bundle.activeStoreId,
        onStart: async () => ({ ok: true }),
        startSidePanelCapture: async () => ({ ok: true }),
        stopSidePanelCapture: noopAsync,
        toggleSidePanelMute: noopAsync,
        sidePanelCanToggleMute: false,
        sidePanelCaptureActive: false,
        onRefreshQuota: noopAsync,
        onNotify: noop,
      }),
    );
    expect(audioRecorderHtml.length).toBeGreaterThan(0);
  });
});

describe('SidePanelErrorBoundary', () => {
  it('renders healthy children directly when no error is thrown', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        SidePanelErrorBoundary,
        null,
        React.createElement('div', { className: 'ok-child' }, 'sidepanel-ready'),
      ),
    );
    expect(html).toContain('sidepanel-ready');
    expect(html).not.toContain('侧边栏渲染异常');
  });

  it('catches a throwing child via getDerivedStateFromError and renders recovery UI with error message and reload button', () => {
    function ThrowingChild(): React.ReactElement {
      throw new Error('Minified React error #310: Rendered more hooks than during the previous render');
    }

    let caughtError: unknown = null;
    try {
      renderToStaticMarkup(React.createElement(ThrowingChild));
    } catch (err) {
      caughtError = err;
    }
    expect(caughtError).toBeInstanceOf(Error);

    const derived = SidePanelErrorBoundary.getDerivedStateFromError(caughtError);
    expect(derived.hasError).toBe(true);
    expect(derived.errorMessage).toContain('Rendered more hooks than during the previous render');

    const boundary = new SidePanelErrorBoundary({
      children: React.createElement(ThrowingChild),
    });
    boundary.state = {
      ...boundary.state,
      ...derived,
    };

    const recoveryEl = boundary.render();
    const recoveryHtml = renderToStaticMarkup(recoveryEl as React.ReactElement);
    expect(recoveryHtml.length).toBeGreaterThan(0);
    expect(recoveryHtml).toContain('sp-guard-card');
    expect(recoveryHtml).toContain('侧边栏渲染异常');
    expect(recoveryHtml).toContain('界面渲染遇到错误，已自动拦截黑屏');
    expect(recoveryHtml).toContain('Rendered more hooks than during the previous render');
    expect(recoveryHtml).toContain('重新加载面板');
    expect(recoveryHtml).toContain('复制错误信息');
  });

  it('safely truncates overly long and non-Error thrown values', () => {
    const longErr = new Error('X'.repeat(900));
    const derivedLong = SidePanelErrorBoundary.getDerivedStateFromError(longErr);
    expect(derivedLong.hasError).toBe(true);
    expect((derivedLong.errorMessage || '').length).toBeLessThanOrEqual(610);
    expect(derivedLong.errorMessage).toMatch(/\.\.\.$/);

    const derivedNonError = SidePanelErrorBoundary.getDerivedStateFromError('raw string failure');
    expect(derivedNonError.hasError).toBe(true);
    expect(derivedNonError.errorMessage).toContain('raw string failure');
  });
});
