export type AdminThemeId = 'claude' | 'white' | 'blue' | 'gray' | 'black';

export interface AdminThemeMeta {
  id: AdminThemeId;
  label: string;
  shortLabel: string;
  description: string;
  swatchBg: string;
  swatchSurface: string;
  swatchAccent: string;
  colorScheme: 'light' | 'dark';
  themeColor: string;
}

export const ADMIN_THEME_STORAGE_KEY = 'douyin_admin_theme_v1';
export const DEFAULT_ADMIN_THEME: AdminThemeId = 'claude';

export const ADMIN_THEMES: readonly AdminThemeMeta[] = [
  {
    id: 'claude',
    label: 'Claude 暖白',
    shortLabel: 'Claude',
    description: '温暖米白纸感底色 + 赤陶焦糖强调色，久看不刺眼',
    swatchBg: '#FAF9F5',
    swatchSurface: '#FFFFFF',
    swatchAccent: '#C96442',
    colorScheme: 'light',
    themeColor: '#FAF9F5',
  },
  {
    id: 'white',
    label: '纯净浅白',
    shortLabel: '浅白',
    description: '高透亮白卡片 + 现代宝蓝点缀，清透极简',
    swatchBg: '#F8FAFC',
    swatchSurface: '#FFFFFF',
    swatchAccent: '#2563EB',
    colorScheme: 'light',
    themeColor: '#F8FAFC',
  },
  {
    id: 'blue',
    label: '商务晴蓝',
    shortLabel: '晴蓝',
    description: '浅晴蓝冷调面板 + 宝石蓝主色，数据大屏利落清晰',
    swatchBg: '#EEF4FD',
    swatchSurface: '#FFFFFF',
    swatchAccent: '#1D4ED8',
    colorScheme: 'light',
    themeColor: '#EEF4FD',
  },
  {
    id: 'gray',
    label: '高级雅灰',
    shortLabel: '雅灰',
    description: '中性浅灰工作台 + 石墨黑炭主色，沉稳低反光',
    swatchBg: '#F1F2F4',
    swatchSurface: '#FAFAFB',
    swatchAccent: '#27272A',
    colorScheme: 'light',
    themeColor: '#F1F2F4',
  },
  {
    id: 'black',
    label: '曜石深黑',
    shortLabel: '深黑',
    description: '纯净曜石黑夜览 + 亮蓝光效，适合暗光盯盘',
    swatchBg: '#09090B',
    swatchSurface: '#141418',
    swatchAccent: '#3B82F6',
    colorScheme: 'dark',
    themeColor: '#09090B',
  },
];

export function isValidAdminTheme(value: unknown): value is AdminThemeId {
  return ADMIN_THEMES.some((item) => item.id === value);
}

export function getThemeMeta(id: AdminThemeId): AdminThemeMeta {
  return ADMIN_THEMES.find((item) => item.id === id) || ADMIN_THEMES[0];
}

export function readStoredJson<T>(key: string, fallback: T): T {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeStoredJson<T>(key: string, value: T): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function getSavedTheme(): AdminThemeId {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_ADMIN_THEME;
    }
    const raw = window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY);
    if (isValidAdminTheme(raw)) return raw;
  } catch {
    // ignore
  }
  return DEFAULT_ADMIN_THEME;
}

export function applyTheme(themeId: AdminThemeId): AdminThemeMeta {
  const meta = getThemeMeta(themeId);
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = meta.id;
      document.documentElement.style.colorScheme = meta.colorScheme;
      const themeColorMeta = document.querySelector('meta[name="theme-color"]');
      if (themeColorMeta) themeColorMeta.setAttribute('content', meta.themeColor);
      const schemeMeta = document.querySelector('meta[name="color-scheme"]');
      if (schemeMeta) schemeMeta.setAttribute('content', meta.colorScheme);
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, meta.id);
    }
  } catch {
    // ignore DOM/storage failures
  }
  return meta;
}
