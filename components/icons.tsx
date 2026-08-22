// Hand-authored line-icon set replacing this app's emoji placeholders
// (🔒 ✓ × ⚠ 💡 ⏳ ▲ ▼ → ＋ − ⇄) with a single consistent visual language —
// 1.75px stroke, round caps/joins, 24x24 viewBox, currentColor throughout
// so every icon inherits whatever text color it's placed in (including the
// chalkboard theme's dark-mode-only palette) instead of carrying its own.
// Mirrored in extension/components/icons.tsx — same paths, kept as a
// second file rather than a shared import because the web app and the
// extension are two separate packages with no shared workspace today
// (same reasoning as this codebase's other small duplicated constants,
// e.g. IR_SLOT_ID).
import type { SVGProps } from "react";

export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

function base(size: number | undefined, props: SVGProps<SVGSVGElement>) {
  return {
    width: size ?? 16,
    height: size ?? 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    ...props,
  };
}

export function IconLock({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <rect x="5" y="11" width="14" height="9" rx="2.5" />
      <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
    </svg>
  );
}

export function IconCheck({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M4.5 12.5 9.5 17.5 19.5 6.5" />
    </svg>
  );
}

export function IconCheckCircle({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M8.25 12.25 11 15l5-6" />
    </svg>
  );
}

export function IconClose({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

export function IconAlertTriangle({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M12 4.5 21 19.5H3L12 4.5Z" strokeLinejoin="round" />
      <path d="M12 10.25v4" />
      <circle cx="12" cy="17" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconLightbulb({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M9 18h6M10 21h4" />
      <path d="M12 3a6.5 6.5 0 0 0-3.6 11.9c.6.42 1.1 1.13 1.1 1.85V17h5v-.25c0-.72.5-1.43 1.1-1.85A6.5 6.5 0 0 0 12 3Z" />
    </svg>
  );
}

export function IconClock({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M12 7.5V12l3.2 2" />
    </svg>
  );
}

// direction: "down" | "up" | "left" | "right" — one shape, rotated, rather
// than four separate chevron components carrying subtly different paths.
export function IconChevron({ size, direction = "down", ...props }: IconProps & { direction?: "down" | "up" | "left" | "right" }) {
  const rotation = { down: 0, up: 180, left: 90, right: -90 }[direction];
  return (
    <svg {...base(size, props)} style={{ transform: `rotate(${rotation}deg)`, ...props.style }}>
      <path d="M5.5 8.5 12 15.5l6.5-7" />
    </svg>
  );
}

export function IconArrowRight({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M4.5 12h14.5M13 6l6.5 6-6.5 6" />
    </svg>
  );
}

export function IconPlus({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconMinus({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function IconSwap({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M4 8h13.5M14 4.5 17.5 8 14 11.5" />
      <path d="M20 16H6.5M10 12.5 6.5 16l3.5 3.5" />
    </svg>
  );
}

export function IconTrendingUp({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path d="M4 16.5 10 10l4 4 6.5-7" />
      <path d="M15 6.5H20.5V12" />
    </svg>
  );
}

// The one filled/brand mark in the set — a stitched football, used as the
// wordmark's icon and the loading/empty-state flourish. Deliberately the
// only shape here that isn't a pure outline stroke icon.
export function IconFootball({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)} strokeWidth={1.4}>
      <ellipse cx="12" cy="12" rx="9" ry="6" transform="rotate(-40 12 12)" />
      <path d="M7.5 16.5l9-9" strokeDasharray="0.1 3" />
      <path d="M9.5 14.5l1.4-1.4M11.5 12.5l1.4-1.4M13.5 10.5l1.4-1.4" />
    </svg>
  );
}

export function IconSpinner({ size, ...props }: IconProps) {
  return (
    <svg {...base(size, props)} className={`animate-spin ${props.className ?? ""}`}>
      <path d="M12 3.75a8.25 8.25 0 1 0 8.25 8.25" strokeOpacity="1" />
    </svg>
  );
}
