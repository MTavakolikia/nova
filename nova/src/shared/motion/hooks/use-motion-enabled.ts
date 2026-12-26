"use client";

import { useMotionContext } from "../motion-context";
import type { MotionCategory, MotionFeature } from "../motion-config";
import { ANIMATION_REGISTRY, type AnimationRole } from "../animation-registry";

/** True when animations for a category (optionally a specific feature) are on. */
export function useMotionEnabled(category: MotionCategory, feature?: MotionFeature): boolean {
  const { resolution } = useMotionContext();
  if (resolution.effectiveMode === "none") return false;
  if (feature) return resolution.features[feature] ?? false;
  return resolution.categories[category] ?? false;
}

/** True when a semantic animation role from the registry is enabled. */
export function useAnimationRoleEnabled(role: AnimationRole): boolean {
  const { category, feature } = ANIMATION_REGISTRY[role];
  return useMotionEnabled(category, feature);
}
