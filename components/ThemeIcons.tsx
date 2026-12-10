/**
 * ThemeIcons.tsx — sun / moon toggle icons (2026-12-10, Ryan:
 * 日間／夜間模式切換放登出旁邊，深色顯示太陽、淺色顯示月亮).
 *
 * Same style as the other top-bar icons (Toolbar.tsx): 16px,
 * stroke currentColor, 1.5px, round caps/joins, no fill. No emoji.
 * The sun is shown while the theme is dark (tap → light); the moon
 * while the theme is light (tap → dark).
 */

export function SunIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="3.5" />
      <path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.7 1.7M14.3 14.3l1.4 1.4M4.3 15.7l1.4-1.4M14.3 5.7l1.4-1.4" />
    </svg>
  );
}

export function MoonIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M17.5 10.66A7.5 7.5 0 1 1 9.34 2.5 5.83 5.83 0 0 0 17.5 10.66Z" />
    </svg>
  );
}
