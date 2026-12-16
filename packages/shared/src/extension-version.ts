import type { ExtensionLatestInfo } from './types.js';

export type ExtensionVersionStatus = 'latest' | 'outdated' | 'legacy' | 'workbench';

export interface ExtensionVersionComparison {
  status: ExtensionVersionStatus;
  label: string;
  gapText: string;
  isOutdated: boolean;
  buildsBehind?: number;
  semverDiffText?: string;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

function parseSemver(version?: string): ParsedSemver | null {
  const m = String(version || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
  };
}

function computeSemverDiffText(clientVersion?: string, latestVersion?: string): string | undefined {
  const client = parseSemver(clientVersion);
  const latest = parseSemver(latestVersion);
  if (!client || !latest) return undefined;

  const majorDiff = latest.major - client.major;
  if (majorDiff > 0) return `落后 ${majorDiff} 个主版本`;
  if (majorDiff < 0) return undefined;

  const minorDiff = latest.minor - client.minor;
  if (minorDiff > 0) return `落后 ${minorDiff} 个次版本`;
  if (minorDiff < 0) return undefined;

  const patchDiff = latest.patch - client.patch;
  if (patchDiff > 0) return `落后 ${patchDiff} 个小版本`;
  return undefined;
}

export function compareExtensionVersions(params: {
  clientType?: 'extension' | 'workbench';
  clientAppVersion?: string;
  clientBuildId?: string;
  latest?: ExtensionLatestInfo | null;
  latestAppVersion?: string;
  latestBuildId?: string;
}): ExtensionVersionComparison {
  if (params.clientType === 'workbench') {
    return {
      status: 'workbench',
      label: '工作台',
      gapText: '本地工作台',
      isOutdated: false,
    };
  }

  const latestAppVersion = (params.latest?.appVersion || params.latestAppVersion || '').trim();
  const latestBuildId = (params.latest?.buildId || params.latestBuildId || '').trim();
  if (!latestBuildId && !latestAppVersion) {
    return {
      status: 'latest',
      label: '版本正常',
      gapText: '服务器尚未构建插件包',
      isOutdated: false,
    };
  }

  const clientAppVersion = (params.clientAppVersion || '').trim();
  const clientBuildId = (params.clientBuildId || '').trim();
  const hasValidSemver = Boolean(parseSemver(clientAppVersion));
  const hasValidBuildId = Boolean(clientBuildId && clientBuildId !== 'dev');

  if (!hasValidSemver && !hasValidBuildId) {
    return {
      status: 'legacy',
      label: '旧版未上报',
      gapText: '旧版插件（未上报版本号，落后服务器最新版，请更新）',
      isOutdated: true,
    };
  }

  if (hasValidBuildId && latestBuildId && clientBuildId === latestBuildId) {
    return {
      status: 'latest',
      label: '已是最新',
      gapText: '与服务器最新构建一致',
      isOutdated: false,
      buildsBehind: 0,
    };
  }

  let buildsBehind: number | undefined;
  const history = params.latest?.history || [];
  if (hasValidBuildId && latestBuildId && history.length > 0) {
    const clientRec = history.find((item) => item.buildId === clientBuildId);
    const latestRec = history.find((item) => item.buildId === latestBuildId);
    if (clientRec && latestRec && latestRec.revision >= clientRec.revision) {
      buildsBehind = Math.max(0, latestRec.revision - clientRec.revision);
    }
  }

  const semverDiffText = computeSemverDiffText(clientAppVersion, latestAppVersion);

  let gapText: string;
  let label: string;
  if (semverDiffText && buildsBehind && buildsBehind > 0) {
    gapText = `${semverDiffText}（落后 ${buildsBehind} 次构建）`;
    label = semverDiffText;
  } else if (semverDiffText) {
    gapText = `${semverDiffText}（当前 v${clientAppVersion.replace(/^v/i, '')} → 最新 v${latestAppVersion.replace(/^v/i, '')}）`;
    label = semverDiffText;
  } else if (buildsBehind && buildsBehind > 0) {
    gapText = `同版本落后 ${buildsBehind} 次构建`;
    label = `落后 ${buildsBehind} 次构建`;
  } else if (!hasValidBuildId) {
    gapText = `开发/旧构建（最新 v${latestAppVersion.replace(/^v/i, '')}）`;
    label = '建议更新';
  } else {
    gapText = `构建不一致（当前 ${clientBuildId.slice(0, 8)} → 最新 ${latestBuildId.slice(0, 8)}）`;
    label = '落后最新构建';
  }

  return {
    status: 'outdated',
    label,
    gapText,
    isOutdated: true,
    buildsBehind,
    semverDiffText,
  };
}
