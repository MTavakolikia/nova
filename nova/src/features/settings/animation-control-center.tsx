"use client";

import { useState } from "react";
import { Accessibility, Check, Loader2, Play, RotateCcw, Sparkles } from "lucide-react";
import { useSessionStore } from "@/stores/session-store";
import { cn } from "@/lib/utils";
import {
  MOTION_CATEGORIES,
  MOTION_FEATURES,
  MOTION_MODES,
  humanizeMotionKey,
  isDefaultMotionPreferences,
  useMotionPreferences,
  type MotionCategory,
  type MotionMode,
  type MotionOverride,
} from "@/shared/motion";
import {
  MOTION_CATEGORY_DESCRIPTIONS,
  MOTION_CATEGORY_LABELS,
  MOTION_MODE_DESCRIPTIONS,
  MOTION_MODE_LABELS,
  MOTION_OVERRIDE_LABELS,
  labelOf,
  motionCopy,
  motionFeatureLabel,
} from "@/shared/motion/motion-labels";

const OVERRIDES: MotionOverride[] = ["inherit", "on", "off"];

/**
 * Animation Control Center (Settings → Appearance → Animations).
 *
 * Global modes, independent category overrides, per-animation overrides and
 * category/global reset. Every change applies immediately (DOM attributes +
 * CSS variables) and is synced to the signed-in account by MotionProvider.
 */
export function AnimationControlCenter() {
  const locale = useSessionStore((s) => s.locale);
  const {
    preferences,
    resolution,
    systemReducedMotion,
    syncState,
    setMode,
    setCategory,
    setFeature,
    resetCategory,
    reset,
  } = useMotionPreferences();
  const [previewKey, setPreviewKey] = useState(0);

  return (
    <section
      className="space-y-6 rounded-2xl border border-app bg-secondary/60 p-4 sm:p-5"
      aria-labelledby="animation-center-heading"
      data-testid="animation-control-center"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id="animation-center-heading" className="flex items-center gap-2 text-base font-semibold text-main">
            <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
            {motionCopy("animations", locale)}
          </h3>
          <p className="mt-1 max-w-prose text-xs leading-5 text-secondary">
            {motionCopy("animationsLead", locale)}
          </p>
        </div>
        <button
          type="button"
          onClick={reset}
          disabled={isDefaultMotionPreferences(preferences)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-app bg-app px-3 py-1.5 text-xs font-medium text-main transition-colors hover:bg-tertiary disabled:opacity-40"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          {motionCopy("resetMotion", locale)}
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium",
            resolution.effectiveMode === "none"
              ? "bg-tertiary text-secondary"
              : "bg-accent/10 text-accent"
          )}
          data-testid="motion-effective-mode"
          data-effective-mode={resolution.effectiveMode}
        >
          <Check className="h-3 w-3" aria-hidden="true" />
          {labelOf(MOTION_MODE_LABELS[resolution.effectiveMode], locale)}
        </span>
        {syncState === "syncing" && (
          <span role="status" className="inline-flex items-center gap-1 text-secondary" data-testid="motion-sync-state">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            {motionCopy("motionSyncing", locale)}
          </span>
        )}
        {syncState === "synced" && (
          <span role="status" className="text-emerald-600 dark:text-emerald-400" data-testid="motion-sync-state">
            {motionCopy("motionSaved", locale)}
          </span>
        )}
        {syncState === "error" && (
          <span role="status" className="text-danger" data-testid="motion-sync-state">
            {motionCopy("motionSyncFailed", locale)}
          </span>
        )}
      </div>

      {systemReducedMotion && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid="motion-reduced-notice"
        >
          <Accessibility className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {motionCopy("motionReducedNotice", locale)}
        </p>
      )}

      {/* Global mode */}
      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-main">{motionCopy("motionMode", locale)}</legend>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={motionCopy("motionMode", locale)}>
          {MOTION_MODES.map((mode: MotionMode) => {
            const active = preferences.mode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`motion-mode-${mode}`}
                onClick={() => setMode(mode)}
                className={cn(
                  "rounded-xl border px-3 py-2.5 text-start transition-colors",
                  active
                    ? "border-accent bg-accent/10 ring-1 ring-accent/40"
                    : "border-app bg-app hover:bg-tertiary"
                )}
              >
                <span className="flex items-center justify-between gap-2 text-sm font-medium text-main">
                  {labelOf(MOTION_MODE_LABELS[mode], locale)}
                  {active && <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-secondary">
                  {labelOf(MOTION_MODE_DESCRIPTIONS[mode], locale)}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* Preview */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-app bg-app p-3">
        <span className="text-xs font-medium text-secondary">{motionCopy("previewMotion", locale)}</span>
        <div
          key={previewKey}
          data-testid="motion-preview"
          className="motion-message-enter inline-flex items-center gap-2 rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-white shadow-sm"
        >
          <Sparkles className="h-3.5 w-3.5 motion-reaction-pop" aria-hidden="true" />
          Nova motion
        </div>
        <button
          type="button"
          onClick={() => setPreviewKey((n) => n + 1)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-secondary px-3 py-1.5 text-xs font-medium text-main transition-colors hover:bg-tertiary"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          {motionCopy("previewMotion", locale)}
        </button>
      </div>

      {/* Categories */}
      <div>
        <h4 className="text-sm font-semibold text-main">{motionCopy("motionCategories", locale)}</h4>
        <p className="mt-0.5 text-xs text-secondary">{motionCopy("motionCategoryHint", locale)}</p>
        <div className="mt-3 space-y-2.5">
          {MOTION_CATEGORIES.map((category: MotionCategory) => {
            const override = preferences.categories[category];
            const effective = resolution.categories[category];
            const categoryLabel = labelOf(MOTION_CATEGORY_LABELS[category], locale);
            const features = MOTION_FEATURES[category];
            const dirty =
              override !== "inherit" ||
              features.some((feature) => preferences.features[feature] !== undefined);
            return (
              <article
                key={category}
                className="rounded-xl border border-app bg-app p-3"
                data-testid={`motion-category-${category}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h5 className="flex items-center gap-2 text-sm font-medium text-main">
                      {categoryLabel}
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                          effective ? "bg-accent/10 text-accent" : "bg-tertiary text-secondary"
                        )}
                        data-testid={`motion-category-effective-${category}`}
                      >
                        {effective ? labelOf(MOTION_OVERRIDE_LABELS.on, locale) : labelOf(MOTION_OVERRIDE_LABELS.off, locale)}
                      </span>
                    </h5>
                    <p className="mt-0.5 text-[11px] leading-4 text-secondary">
                      {labelOf(MOTION_CATEGORY_DESCRIPTIONS[category], locale)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="sr-only" htmlFor={`motion-cat-${category}`}>
                      {categoryLabel}
                    </label>
                    <select
                      id={`motion-cat-${category}`}
                      value={override}
                      onChange={(event) => setCategory(category, event.target.value as MotionOverride)}
                      className="rounded-lg border border-app bg-secondary px-2.5 py-1.5 text-xs text-main outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    >
                      {OVERRIDES.map((value) => (
                        <option key={value} value={value}>
                          {labelOf(MOTION_OVERRIDE_LABELS[value], locale)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => resetCategory(category)}
                      disabled={!dirty}
                      title={motionCopy("resetMotion", locale)}
                      aria-label={`${motionCopy("resetMotion", locale)}: ${categoryLabel}`}
                      className="rounded-lg p-1.5 text-secondary transition-colors hover:bg-tertiary hover:text-main disabled:opacity-35"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <details className="group mt-2.5">
                  <summary className="cursor-pointer list-none text-xs font-medium text-accent hover:underline">
                    {motionCopy("motionFeatures", locale)} ({features.length})
                  </summary>
                  <p className="mt-1 text-[11px] leading-4 text-secondary">
                    {motionCopy("motionFeaturesHint", locale)}
                  </p>
                  <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                    {features.map((feature) => {
                      const featureOverride = preferences.features[feature] ?? "inherit";
                      const featureLabel = motionFeatureLabel(feature, locale, humanizeMotionKey(feature));
                      const enabled = resolution.features[feature];
                      return (
                        <label
                          key={feature}
                          className="flex items-center justify-between gap-2 rounded-lg bg-secondary/70 px-2.5 py-1.5"
                        >
                          <span className="min-w-0 truncate text-xs text-main">
                            {featureLabel}
                            <span
                              className={cn(
                                "ms-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle",
                                enabled ? "bg-emerald-500" : "bg-zinc-400/70"
                              )}
                              aria-hidden="true"
                            />
                          </span>
                          <select
                            aria-label={featureLabel}
                            value={featureOverride}
                            onChange={(event) =>
                              setFeature(feature, event.target.value as MotionOverride)
                            }
                            className="shrink-0 rounded-md border border-app bg-app px-1.5 py-0.5 text-[11px] text-main outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                          >
                            {OVERRIDES.map((value) => (
                              <option key={value} value={value}>
                                {labelOf(MOTION_OVERRIDE_LABELS[value], locale)}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </details>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
