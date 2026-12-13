// The theme choice before React runs (no hooks here: the server layout imports it).

export type ThemeMode = 'light' | 'dark';
export const THEME_KEY = 'lattice.theme';

/** Runs before the first paint: the saved choice, else the system setting. */
export const THEME_BOOT = `(function(){try{var s=localStorage.getItem('${THEME_KEY}');var m=s==='light'||s==='dark'?s:(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=m;}catch(e){document.documentElement.dataset.theme='light';}})();`;
