import { browser } from '$app/env';

/** 'system' follows the operating system's light or dark setting. */
export type ThemeChoice = 'system' | 'light' | 'dark';

/** Also read by the inline script in src/app.html, which applies the theme before the first paint. */
const storageKey = 'portfolio-theme';

function savedChoice(): ThemeChoice {
  try {
    const value = localStorage.getItem(storageKey);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

/** The theme chosen on this device. The palette switches through `data-theme` on <html>. */
class Theme {
  choice = $state<ThemeChoice>('system');
  /** True while the dark palette is in use, whether chosen or inherited from the system. */
  dark = $state(false);
  #system: MediaQueryList | null = null;

  constructor() {
    if (!browser) return;
    this.#system = matchMedia('(prefers-color-scheme: dark)');
    this.choice = savedChoice();
    this.#system.addEventListener('change', () => this.#apply());
    // Another tab changed the choice.
    window.addEventListener('storage', (event) => {
      if (event.key !== storageKey) return;
      this.choice = savedChoice();
      this.#apply();
    });
    this.#apply();
  }

  set(choice: ThemeChoice) {
    this.choice = choice;
    try {
      if (choice === 'system') localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, choice);
    } catch { /* storage is blocked: the choice lasts until the page reloads */ }
    this.#apply();
  }

  // Runs synchronously, so effects that read the theme tokens (the value chart) already see the new palette.
  #apply() {
    this.dark = this.choice === 'dark' || (this.choice === 'system' && !!this.#system?.matches);
    const root = document.documentElement;
    root.dataset.theme = this.dark ? 'dark' : 'light';
    const nav = getComputedStyle(root).getPropertyValue('--nav').trim();
    if (nav) for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = nav;
  }
}

export const theme = new Theme();
