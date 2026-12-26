"use client";

import { useMotionContext } from "../motion-context";

/** OS-level `prefers-reduced-motion: reduce` state, tracked live. */
export function useReducedMotion(): boolean {
  return useMotionContext().systemReducedMotion;
}

/** True when the effective mode disables all animation (OS or user setting). */
export function useAnimationsDisabled(): boolean {
  const { resolution } = useMotionContext();
  return resolution.effectiveMode === "none";
}
