// What a view is and what it receives. Views live in src/views/, are registered in
// src/views/index.ts and are pure functions of (root, ctx): they read the store and the model,
// paint into `root` and attach listeners to elements inside it.

import type { MessageKey } from '../i18n';
import type { Model } from '../model';
import type { Config } from '../store';
import type { IconName } from '../ui/components';

export interface ViewContext {
  /** UI state of this view that survives repaints and navigation (selected tab, filters…). */
  state: Record<string, unknown>;
  /** Second part of the route: #settings/data → 'data'. */
  sub: string | null;
  /** Everything computed from movements and prices; null until there is data. Views with
   *  `data: true` are only painted when it exists. */
  model: Model | null;
  /** Repaints this view without the entry animation (after a control changes). */
  rerender(): void;
  /** Navigates to a route: navigate('settings/data'). */
  navigate(route: string): void;
  /** Changes a preference, saves it and applies it to the whole app. */
  setPreference<K extends keyof Config['preferences']>(
    key: K,
    value: Config['preferences'][K],
  ): Promise<void>;
  /** Recomputes the model with the last prices (after the config changes) and repaints. */
  recompute(): void;
  /** Loads prices again (from Yahoo with `force`) and repaints. */
  reloadPrices(opts?: { force?: boolean }): Promise<void>;
  /** Loads only the benchmark again and repaints. */
  reloadBenchmark(): Promise<void>;
  /** Forgets part of another view's state (e.g. the plan's minimums after Settings changes them). */
  forget(view: string, keys: string[]): void;
  /** Last close of an exchange rate: undefined while it downloads (the view repaints), null if none. */
  rate(pair: string): number | null | undefined;
}

export interface View {
  /** Route id: #<id>. Lowercase, no slashes. */
  id: string;
  title: MessageKey;
  icon: IconName;
  /** Where the sidebar shows it: the main list, the footer, or nowhere (reachable by route only). */
  nav: 'main' | 'footer' | 'hidden';
  /** Needs imported movements: without them the welcome screen is shown instead. */
  data?: boolean;
  render(root: HTMLElement, ctx: ViewContext): void;
}
