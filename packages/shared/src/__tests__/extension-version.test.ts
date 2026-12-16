import { describe, expect, it } from 'vitest';
import { compareExtensionVersions } from '../extension-version.js';
import type { ExtensionLatestInfo } from '../types.js';

const latestInfo: ExtensionLatestInfo = {
  appVersion: '1.2.1',
  buildId: 'build_rev3',
  revision: 3,
  builtAt: 1_700_000_000_000,
  history: [
    { buildId: 'build_rev1', appVersion: '1.1.0', revision: 1, builtAt: 1_699_990_000_000 },
    { buildId: 'build_rev2', appVersion: '1.2.0', revision: 2, builtAt: 1_699_995_000_000 },
    { buildId: 'build_rev3', appVersion: '1.2.1', revision: 3, builtAt: 1_700_000_000_000 },
  ],
};

describe('compareExtensionVersions', () => {
  it('marks matching buildId as latest', () => {
    const res = compareExtensionVersions({
      clientType: 'extension',
      clientAppVersion: '1.2.1',
      clientBuildId: 'build_rev3',
      latest: latestInfo,
    });
    expect(res.status).toBe('latest');
    expect(res.isOutdated).toBe(false);
    expect(res.buildsBehind).toBe(0);
  });

  it('flags legacy extension clients without reported version/buildId', () => {
    const res = compareExtensionVersions({
      clientType: 'extension',
      clientAppVersion: undefined,
      clientBuildId: undefined,
      latest: latestInfo,
    });
    expect(res.status).toBe('legacy');
    expect(res.isOutdated).toBe(true);
    expect(res.gapText).toContain('未上报版本号');
  });

  it('reports semver and build revision lag when client is behind', () => {
    const res = compareExtensionVersions({
      clientType: 'extension',
      clientAppVersion: '1.1.0',
      clientBuildId: 'build_rev1',
      latest: latestInfo,
    });
    expect(res.status).toBe('outdated');
    expect(res.isOutdated).toBe(true);
    expect(res.buildsBehind).toBe(2);
    expect(res.label).toContain('落后 1 个次版本');
    expect(res.gapText).toContain('落后 2 次构建');
  });

  it('reports build lag even when semver matches', () => {
    const sameSemverLatest: ExtensionLatestInfo = {
      ...latestInfo,
      appVersion: '1.1.0',
    };
    const res = compareExtensionVersions({
      clientType: 'extension',
      clientAppVersion: '1.1.0',
      clientBuildId: 'build_rev1',
      latest: sameSemverLatest,
    });
    expect(res.status).toBe('outdated');
    expect(res.isOutdated).toBe(true);
    expect(res.buildsBehind).toBe(2);
    expect(res.label).toBe('落后 2 次构建');
  });

  it('keeps workbench clients out of extension update alerts', () => {
    const res = compareExtensionVersions({
      clientType: 'workbench',
      latest: latestInfo,
    });
    expect(res.status).toBe('workbench');
    expect(res.isOutdated).toBe(false);
  });
});
