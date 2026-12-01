/**
 * Inline line icons for the top-level tab bar, drawn with react-native-svg so the web
 * export needs no icon-font or SVG-asset plumbing. Each takes the active/inactive colour.
 */
import type { ReactNode } from 'react';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';

const stroke = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.8 } as const;

function icon(color: string, size: number, children: ReactNode) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" {...stroke} stroke={color}>{children}</Svg>
  );
}

/** Lobby — the Spaces you belong to, as an even grid. */
export function LobbyIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <Rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <Rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <Rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
    </>
  ));
}

/** Connections — two nodes joined by an edge. */
export function ConnectionsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="5" cy="12" r="3.2" />
      <Line x1="8.4" y1="12" x2="15.4" y2="12" />
      <Circle cx="19" cy="12" r="3.2" />
    </>
  ));
}

/** Profile — a person. */
export function ProfileIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="12" cy="8" r="3.8" />
      <Path d="M4.6 20.1c1.5-3.1 4.1-4.6 7.4-4.6s5.9 1.5 7.4 4.6" />
    </>
  ));
}

/** Open / go in — an arrow pointing right. */
export function ArrowRightIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Line x1="4" y1="12" x2="19" y2="12" />
      <Path d="M13 6l6 6-6 6" />
    </>
  ));
}