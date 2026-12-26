import type { MotionCategory, MotionFeature } from "./motion-config";

export type AnimationRole =
  | "messageEnter"
  | "reactionPicker"
  | "typingDots"
  | "modalPanel"
  | "modalBackdrop"
  | "heroReveal"
  | "ambientBackground"
  | "aiPanel"
  | "aiStreamingCursor"
  | "toast"
  | "skeleton";

/**
 * Semantic animation roles mapped to a category/feature pair. Components ask
 * for a role (or a feature directly) so the Animation Control Center can
 * disable any effect without component-level conditionals scattered around.
 */
export const ANIMATION_REGISTRY: Record<
  AnimationRole,
  { category: MotionCategory; feature: MotionFeature }
> = {
  messageEnter: { category: "messaging", feature: "messageAppear" },
  reactionPicker: { category: "messaging", feature: "messageReaction" },
  typingDots: { category: "messaging", feature: "typingIndicator" },
  modalPanel: { category: "navigation", feature: "modal" },
  modalBackdrop: { category: "navigation", feature: "modal" },
  heroReveal: { category: "navigation", feature: "pageTransition" },
  ambientBackground: { category: "decorative", feature: "ambientEffects" },
  aiPanel: { category: "ai", feature: "aiContentAppear" },
  aiStreamingCursor: { category: "ai", feature: "aiStreamingCursor" },
  toast: { category: "interface", feature: "toast" },
  skeleton: { category: "interface", feature: "skeleton" },
};

/** CSS class names registered for semantic animation roles. */
export const ANIMATION_CLASSES: Record<AnimationRole, string> = {
  messageEnter: "motion-message-enter",
  reactionPicker: "motion-reaction-pop",
  typingDots: "motion-typing",
  modalPanel: "motion-modal-panel",
  modalBackdrop: "motion-modal-backdrop",
  heroReveal: "motion-hero-reveal",
  ambientBackground: "motion-ambient",
  aiPanel: "motion-ai-panel",
  aiStreamingCursor: "motion-streaming-cursor",
  toast: "motion-toast",
  skeleton: "motion-skeleton",
};
