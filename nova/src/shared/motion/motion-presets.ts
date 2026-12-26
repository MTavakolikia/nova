import type { Transition, Variants } from "framer-motion";
import type { MotionResolution } from "./motion-config";

/** Shared easing curve matching the CSS `--motion-ease` token. */
export const NOVA_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

export type MotionTier = "fast" | "base" | "slow";

export function motionSeconds(resolution: MotionResolution, tier: MotionTier = "base"): number {
  return resolution.durations[tier] / 1000;
}

export function transitionFor(
  resolution: MotionResolution,
  tier: MotionTier = "base",
  extra: Omit<Transition, "duration"> = {}
): Transition {
  return { duration: motionSeconds(resolution, tier), ease: NOVA_EASE, ...extra };
}

/** Fade + lift entrance used for hero sections and cards. */
export function fadeUpVariants(resolution: MotionResolution): Variants {
  return {
    hidden: { opacity: 0, y: 10 },
    visible: {
      opacity: 1,
      y: 0,
      transition: transitionFor(resolution, "slow"),
    },
  };
}

/** Scale + fade used for modal panels, popovers and reaction pickers. */
export function scaleFadeVariants(resolution: MotionResolution): Variants {
  return {
    hidden: { opacity: 0, scale: 0.97 },
    visible: {
      opacity: 1,
      scale: 1,
      transition: transitionFor(resolution, "base"),
    },
    exit: {
      opacity: 0,
      scale: 0.98,
      transition: transitionFor(resolution, "fast"),
    },
  };
}

/** Backdrop fade used behind modals and drawers. */
export function backdropVariants(resolution: MotionResolution): Variants {
  return {
    hidden: { opacity: 0 },
    visible: { opacity: 1, transition: transitionFor(resolution, "fast") },
    exit: { opacity: 0, transition: transitionFor(resolution, "fast") },
  };
}
