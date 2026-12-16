import React from 'react';
import { Check, Palette } from 'lucide-react';
import { ADMIN_THEMES, type AdminThemeId } from '../theme';

interface ThemeSwitcherProps {
  theme: AdminThemeId;
  onChange: (next: AdminThemeId) => void;
  compact?: boolean;
}

export function ThemeSwitcher({ theme, onChange, compact = false }: ThemeSwitcherProps) {
  return (
    <div
      className={`theme-switcher ${compact ? 'compact' : ''}`}
      role="group"
      aria-label="界面配色主题切换"
      title="选择后台配色主题（会自动记住您的选择）"
    >
      <span className="theme-switcher-icon" aria-hidden="true">
        <Palette size={13} />
      </span>
      {ADMIN_THEMES.map((item) => {
        const active = theme === item.id;
        return (
          <button
            key={item.id}
            type="button"
            className={`theme-swatch-btn ${active ? 'active' : ''}`}
            onClick={() => onChange(item.id)}
            title={`${item.label}：${item.description}`}
            aria-pressed={active}
          >
            <span
              className="theme-swatch-dot"
              style={{
                background: `linear-gradient(135deg, ${item.swatchBg} 52%, ${item.swatchAccent} 52%)`,
              }}
            >
              {active && <Check size={9} strokeWidth={3} />}
            </span>
            <span className="theme-swatch-label">
              {compact ? item.shortLabel : item.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
