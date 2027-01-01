/**
 * Inline line icons (tab bar, the module grid, and actions), drawn with
 * react-native-svg so web + native need no icon font. Each takes the active/inactive colour.
 */
import type { ReactNode } from 'react';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';

const stroke = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.8 } as const;

function icon(color: string, size: number, children: ReactNode) {
  return <Svg width={size} height={size} viewBox="0 0 24 24" {...stroke} stroke={color}>{children}</Svg>;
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

/** Back — a chevron pointing left. */
export function ChevronLeftIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M15 18l-6-6 6-6" />);
}

/** Forward — a chevron pointing right (list rows, opening items). */
export function ChevronRightIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M9 18l6-6-6-6" />);
}

/** Add / create / found. */
export function PlusIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Line x1="12" y1="5" x2="12" y2="19" />
      <Line x1="5" y1="12" x2="19" y2="12" />
    </>
  ));
}

/** Confirm / done. */
export function CheckIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M20 6L9 17l-5-5" />);
}

/** Dismiss / decline. */
export function CloseIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Line x1="18" y1="6" x2="6" y2="18" />
      <Line x1="6" y1="6" x2="18" y2="18" />
    </>
  ));
}

/** Scan a QR / invitation code. */
export function ScanIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M3 7V5a2 2 0 0 1 2-2h2" />
      <Path d="M17 3h2a2 2 0 0 1 2 2v2" />
      <Path d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <Path d="M7 21H5a2 2 0 0 1-2-2v-2" />
      <Line x1="7" y1="12" x2="17" y2="12" />
    </>
  ));
}

/** Private / personal space. */
export function LockIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Rect x="3" y="11" width="18" height="11" rx="2" />
      <Path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>
  ));
}

/** Reporting something. */
export function FlagIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M5 22V4c3-2 6-2 9 0s4 2 6 1v10c-2 1-4 1-6-1s-6-2-9 0" />);
}

/** A reference / link (assets, invitations by link). */
export function LinkIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <Path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </>
  ));
}

/** Send / invite. */
export function SendIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Line x1="22" y1="2" x2="11" y2="13" />
      <Path d="M22 2L15 22l-4-9-9-4 20-7z" />
    </>
  ));
}

/** AI assistant / spark. */
export function SparkIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <Path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </>
  ));
}

/** Purpose — a compass. */
export function PurposeIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="12" cy="12" r="9" />
      <Path d="M16.2 7.8l-2.1 6.3-6.3 2.1 2.1-6.3 6.3-2.1z" />
    </>
  ));
}

/** Members — people. */
export function MembersIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="9" cy="7" r="4" />
      <Path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <Path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <Path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>
  ));
}

/** Chat — a message bubble. */
export function ChatIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <Path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  ));
}

/** Meetings — a calendar. */
export function MeetingsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Rect x="3" y="5" width="18" height="16" rx="2" />
      <Line x1="16" y1="3" x2="16" y2="7" />
      <Line x1="8" y1="3" x2="8" y2="7" />
      <Line x1="3" y1="11" x2="21" y2="11" />
    </>
  ));
}

/** Decisions — a closed, confirmed decision. */
export function DecisionsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="12" cy="12" r="9" />
      <Path d="M8.5 12.5l2.5 2.5 4.5-5.5" />
    </>
  ));
}

/** Votes — a ballot with a check. */
export function VotesIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
      <Path d="M9 11l3 3L22 4" />
    </>
  ));
}

/** Tensions — a spark of tension. */
export function TensionsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />);
}

/** Agreements — a document. */
export function AgreementsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <Path d="M14 2v6h6" />
      <Line x1="16" y1="13" x2="8" y2="13" />
      <Line x1="16" y1="17" x2="8" y2="17" />
    </>
  ));
}

/** Groups / teams — stacked layers. */
export function GroupsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M12 2L2 7l10 5 10-5-10-5z" />
      <Path d="M2 17l10 5 10-5" />
      <Path d="M2 12l10 5 10-5" />
    </>
  ));
}

/** Roles — a tag. */
export function RolesIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
      <Line x1="7" y1="7" x2="7.01" y2="7" />
    </>
  ));
}

/** Metrics — a bar chart. */
export function MetricsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Line x1="18" y1="20" x2="18" y2="10" />
      <Line x1="12" y1="20" x2="12" y2="4" />
      <Line x1="6" y1="20" x2="6" y2="14" />
    </>
  ));
}

/** Finances — a dollar sign. */
export function FinancesIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M12 1v22" />
      <Path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
    </>
  ));
}

/** Payments — a card. */
export function PaymentsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <Path d="M3 10h18" />
      <Path d="M7 15h3" />
    </>
  ));
}

/** Skills — a star. */
export function SkillsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />);
}

/** Assets — an archive box (documents + references). */
export function AssetsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M21 8v13H3V8" />
      <Path d="M1 3h22v5H1z" />
      <Line x1="10" y1="12" x2="14" y2="12" />
    </>
  ));
}

/** Workboards — kanban columns. */
export function BoardIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Rect x="3" y="3" width="6" height="18" rx="1.5" />
      <Rect x="11" y="3" width="6" height="12" rx="1.5" />
      <Rect x="19" y="3" width="2.5" height="18" rx="1.25" />
    </>
  ));
}

/** A server — two boxes in a rack. */
export function ServerIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Rect x="3" y="4" width="18" height="7" rx="2" />
      <Rect x="3" y="13" width="18" height="7" rx="2" />
      <Line x1="7" y1="7.5" x2="7.01" y2="7.5" />
      <Line x1="7" y1="16.5" x2="7.01" y2="16.5" />
    </>
  ));
}

/** Documents — a page with lines of text. */
export function DocumentIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <Path d="M14 2v6h6" />
      <Line x1="8" y1="13" x2="16" y2="13" />
      <Line x1="8" y1="17" x2="14" y2="17" />
    </>
  ));
}

/** Rules / governance — a shield. */
export function RulesIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <Path d="M9 11.5l2 2 4-4" />
    </>
  ));
}

/** Information / help. */
export function InfoIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="12" cy="12" r="9" />
      <Line x1="12" y1="11" x2="12" y2="16" />
      <Line x1="12" y1="8" x2="12.01" y2="8" />
    </>
  ));
}


/** Edit / amend / sign — a pen. */
export function PencilIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />);
}

/** Recognition — a medal. */
export function AwardIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="12" cy="8" r="6" />
      <Path d="M8.2 13.2L7 22l5-3 5 3-1.2-8.8" />
    </>
  ));
}

/** Settings — sliders. */
export function SettingsIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <Circle cx="15" cy="7" r="2" />
      <Circle cx="9" cy="17" r="2" />
    </>
  ));
}

/** Backup — an arrow into a tray. */
export function BackupIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, <Path d="M12 3v12M7 10l5 5 5-5M4 20h16" />);
}

/** Find — a magnifying glass. */
export function SearchIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Circle cx="11" cy="11" r="7" />
      <Line x1="16" y1="16" x2="21" y2="21" />
    </>
  ));
}

/** Notifications — a bell. */
export function BellIcon({ color, size = 24 }: { color: string; size?: number }) {
  return icon(color, size, (
    <>
      <Path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <Path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </>
  ));
}
