import { useSyncExternalStore } from 'react';
import { Icon } from './ui.tsx';

type Theme = 'light' | 'dark';
const root = document.documentElement;
const listeners = new Set<() => void>();
const read = (): Theme => (root.dataset.theme === 'dark' ? 'dark' : 'light');

function apply(theme: Theme) {
  root.dataset.theme = theme;
  document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!.content = theme === 'dark' ? '#0d1310' : '#f3f6f3';
  listeners.forEach((l) => l());
}

const saved = () => {
  try { return localStorage.getItem('theme'); } catch { return null; }
};

// Until someone picks a theme, keep following the device.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  if (!saved()) apply(e.matches ? 'dark' : 'light');
});

export const useTheme = (): Theme => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), read);

export function ThemeToggle() {
  const theme = useTheme();
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  const label = `Switch to ${next} mode`;
  return (
    <button
      className="icon-button"
      aria-label={label}
      title={label}
      onClick={() => {
        try { localStorage.setItem('theme', next); } catch { /* private browsing */ }
        apply(next);
      }}
    >
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
    </button>
  );
}
