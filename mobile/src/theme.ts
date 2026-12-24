/** Colours, type and sizes shared by every screen: the look of the landing page's illustrated example. */
import { IS_WEB } from './session';

const LIGHT = {
  bg: '#f8f7fc', card: '#ffffff', fg: '#1f1b3a', muted: '#5a5675', border: '#e2e0ee',
  accent: '#5146c4', onAccent: '#ffffff', deep: '#2b2370',
  /** Quiet fills: behind an icon, a chat bubble, a badge. */
  tint: '#eeecfa', bubble: '#f1f0f8',
  danger: '#b81f45', dangerTint: '#fdebf0', ok: '#1d5a0b', okTint: '#e9f8e1', warm: '#8a4300', warmTint: '#fff1e2',
  dot: '#e0264f',
};
export type Theme = typeof LIGHT;

export function useTheme(): Theme { return LIGHT; }

/** Rounded letters for titles where the device has them. */
export const HEADING = 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** Every button is this tall. */
export const CONTROL = 44;
/** Pages stay readable on a wide screen. */
export const PAGE_WIDTH = 760;
export const WIDE_PAGE = 1200;
/** Room for a phone's status bar; a browser has its own. */
export const TOP_INSET = IS_WEB ? 8 : 52;
