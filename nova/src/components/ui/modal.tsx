"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/**
 * Reusable accessible modal / bottom-sheet primitive.
 *
 * - `role="dialog"` + `aria-modal`, labelled by `label` (or `labelledBy`)
 * - Closes on Escape (unless `dismissible === false`) and backdrop click
 *   (unless `closeOnBackdrop === false`)
 * - Moves focus inside on open and restores it on close
 * - Keeps Tab focus within the dialog and locks background scroll
 * - Automatically renders as a bottom sheet on small screens (<768px)
 */
export function Modal({
  open,
  onClose,
  label,
  children,
  className,
  panelClassName,
  dismissible = true,
  closeOnBackdrop = true,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: React.ReactNode;
  className?: string;
  panelClassName?: string;
  dismissible?: boolean;
  closeOnBackdrop?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const focusable = () =>
      panel
        ? [...panel.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )].filter((el) => el.offsetParent !== null || el === panel)
        : [];

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (dismissible) onCloseRef.current();
        return;
      }
      if (event.key === "Tab") {
        const items = focusable();
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    // Defer focus until the portal content is mounted.
    const raf = requestAnimationFrame(() => {
      const currentPanel = panelRef.current;
      if (!currentPanel) return;
      const target =
        currentPanel.querySelector<HTMLElement>("[data-autofocus]") ??
        [...currentPanel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )].filter((el) => el.offsetParent !== null)[0] ??
        currentPanel;
      target?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, [open, dismissible]);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      className={cn(
        "motion-modal-backdrop fixed inset-0 z-[60] flex items-end justify-center bg-black/45 p-0 backdrop-blur-[2px] md:items-center md:p-4",
        className
      )}
      onMouseDown={(event) => {
        if (!dismissible || !closeOnBackdrop) return;
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={cn(
          "nova-modal-panel motion-modal-panel max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-app bg-app pb-[env(safe-area-inset-bottom)] text-main shadow-2xl outline-none md:max-h-[90dvh] md:rounded-2xl md:pb-0",
          panelClassName
        )}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}

/** Accessible bottom sheet built on the shared modal primitive. */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  className,
  labelledBy,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  className?: string;
  labelledBy?: string;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      label={title}
      panelClassName={cn("max-w-lg p-0", className)}
    >
      <div className="flex items-center justify-between gap-3 border-b border-app px-4 py-3">
        <h3 id={labelledBy} className="text-sm font-semibold text-main">
          {title}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="nova-btn nova-btn-ghost h-9 w-9 min-h-0 rounded-full p-0"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="p-4">{children}</div>
    </Modal>
  );
}

/** Side drawer (used for secondary navigation / panels). */
export function Drawer({
  open,
  onClose,
  title,
  children,
  side = "start",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  side?: "start" | "end";
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex" role="presentation">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="motion-modal-backdrop absolute inset-0 bg-black/45"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          "nova-modal-panel motion-sheet-panel relative z-10 flex h-full w-[min(20rem,86vw)] flex-col overflow-y-auto border-app bg-app shadow-2xl",
          side === "start" ? "me-auto border-e" : "ms-auto border-s"
        )}
      >
        <div className="flex items-center justify-between border-b border-app px-4 py-3">
          <h2 className="text-sm font-semibold text-main">{title}</h2>
          <button type="button" onClick={onClose} className="nova-btn nova-btn-ghost h-9 w-9 min-h-0 rounded-full p-0" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="flex-1 p-3">{children}</div>
      </div>
    </div>
  );
}
