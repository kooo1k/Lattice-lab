// Light or dark, for client components: follows the system setting until the person picks one, then remembers it.
import { useSyncExternalStore } from 'react';
import { THEME_KEY, type ThemeMode } from './themeBoot';

export type { ThemeMode };

function current(): ThemeMode {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function subscribe(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  // Without a saved choice the page follows the system setting as it changes.
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const onSystem = () => {
    if (!localStorage.getItem(THEME_KEY)) document.documentElement.dataset.theme = mq.matches ? 'dark' : 'light';
  };
  mq.addEventListener('change', onSystem);
  return () => {
    mo.disconnect();
    mq.removeEventListener('change', onSystem);
  };
}

/** The theme on screen; re-renders when it changes. */
export function useThemeMode(): ThemeMode {
  return useSyncExternalStore(subscribe, current, () => 'light');
}

/** Switches the theme and remembers the choice. */
export function setThemeMode(mode: ThemeMode): void {
  document.documentElement.dataset.theme = mode;
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}
