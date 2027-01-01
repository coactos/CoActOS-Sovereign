/** Colours, type and sizes shared by every screen: the look of the landing page's illustrated example. */
import { useSyncExternalStore } from 'react';
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { inDeviceShell } from './device-bridge';
import { IS_WEB } from './session';

const LIGHT = {
  bg: '#f8f7fc', card: '#ffffff', fg: '#1f1b3a', muted: '#5a5675', border: '#e2e0ee',
  accent: '#5146c4', onAccent: '#ffffff', deep: '#2b2370',
  /** Quiet fills: behind an icon, a chat bubble, a badge. */
  tint: '#eeecfa', bubble: '#f1f0f8',
  danger: '#b81f45', dangerTint: '#fdebf0', ok: '#1d5a0b', okTint: '#e9f8e1', warm: '#8a4300', warmTint: '#fff1e2',
  dot: '#e0264f',
  /** Around a field or a box to tick. */ line: '#b9b5d3',
  /** The coloured edge of a membership card. */ edge: '#b9e8a2',
};
export type Theme = typeof LIGHT;

const DARK: Theme = {
  bg: '#14121f', card: '#1f1c2f', fg: '#f1effa', muted: '#b6b1cd', border: '#39344f',
  accent: '#aca4ff', onAccent: '#17132e', deep: '#dcd7ff',
  tint: '#2e294a', bubble: '#28243d',
  danger: '#ff9bb1', dangerTint: '#46212e', ok: '#a4e58e', okTint: '#213a1a', warm: '#ffbd80', warmTint: '#46301a',
  dot: '#ff5c80',
  line: '#6f6991', edge: '#4c7a37',
};

export type Appearance = 'light' | 'dark';
const KEY = 'coactos.appearance';
const listeners = new Set<() => void>();
let chosen: Appearance = (() => { try { return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; } })();

/** What is outside the app's own drawing: the page behind it, the browser's own controls and the phone's status bar. */
function surroundings() {
  if (typeof document !== 'undefined') {
    document.documentElement.style.colorScheme = chosen;
    document.body?.style.setProperty('background-color', (chosen === 'dark' ? DARK : LIGHT).bg);
  }
  // An Android WebView before 140 can't draw behind the phone's own strips. Android colors them by its own setting, so the clock has to follow that.
  const beside = Number(/Chrome\/(\d+)/.exec(globalThis.navigator?.userAgent ?? '')?.[1] ?? 999) < 140;
  if (inDeviceShell()) void SystemBars.setStyle({ style: beside ? SystemBarsStyle.Default : chosen === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => { /* an older shell */ });
}
surroundings();

/** Light unless this person chose dark on this device. */
export const appearance = {
  get: () => chosen,
  set: (a: Appearance) => {
    chosen = a;
    try { localStorage.setItem(KEY, a); } catch { /* it lasts until the app closes */ }
    surroundings();
    for (const l of listeners) l();
  },
  subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
};
export const useAppearance = () => useSyncExternalStore(appearance.subscribe, appearance.get, appearance.get);

export function useTheme(): Theme { return useAppearance() === 'dark' ? DARK : LIGHT; }

/** Rounded letters for titles where the device has them. */
export const HEADING = 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
/** Every button is this tall. */
export const CONTROL = 44;
/** Pages stay readable on a wide screen. */
export const PAGE_WIDTH = 760;
export const WIDE_PAGE = 1200;
/** Room for a phone's status bar; a browser has its own. */
/**
 * Room for the phone's own strip at that edge (clock and battery, or the home bar), at least `least` and with `more` added.
 * Capacitor sets the variable on Android, where an older WebView reports the wrong room itself; on an iPhone it is the browser's.
 * React Native's types know no CSS lengths; the app is always drawn by a browser, which does.
 */
export const edge = (side: 'top' | 'bottom', { least = 0, more = 0 } = {}): number => (IS_WEB
  ? Math.max(8, least) + more
  : `calc(max(${least}px, var(--safe-area-inset-${side}, env(safe-area-inset-${side}, 0px))) + ${more}px)` as unknown as number);
