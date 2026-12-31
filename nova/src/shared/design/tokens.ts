/**
 * Centralized design tokens for the Nova redesign.
 *
 * CSS variables live in `src/app/globals.css`; this module is the single
 * source of truth for values that JS needs (breakpoints, media queries,
 * z-index layers and motion durations). Tailwind's default screens are aligned
 * with the same breakpoint list documented in docs/ux-ui-audit.md.
 */

export const BREAKPOINTS = {
  xs: 320,
  sm: 360,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1440,
} as const;

/** Widths verified in the responsive test matrix. */
export const TEST_VIEWPORTS = [320, 360, 375, 390, 430, 768, 1024, 1280, 1440] as const;

export const Z_INDEX = {
  base: 0,
  sticky: 10,
  overlay: 30,
  modal: 60,
  popover: 70,
  toast: 80,
  tooltip: 90,
} as const;

export const RADIUS = {
  sm: "0.5rem",
  md: "0.75rem",
  lg: "1rem",
  xl: "1.25rem",
  "2xl": "1.5rem",
  pill: "999px",
} as const;

export const SPACING = {
  touchTarget: "2.75rem", // 44px accessible minimum
  pageX: "1rem",
  pageXDesktop: "1.5rem",
} as const;

export const MOTION = {
  fast: 120,
  base: 200,
  slow: 320,
  ease: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  easeOut: "cubic-bezier(0.16, 1, 0.3, 1)",
} as const;

/** Media query helpers kept in one place so components do not hardcode widths. */
export const MEDIA = {
  mobileMax: "(max-width: 767px)",
  tabletUp: "(min-width: 768px)",
  desktopUp: "(min-width: 1024px)",
  coarsePointer: "(pointer: coarse)",
} as const;

export const SAFE_AREA = {
  bottom: "env(safe-area-inset-bottom, 0px)",
  top: "env(safe-area-inset-top, 0px)",
} as const;
