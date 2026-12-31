"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import * as RadixDropdown from "@radix-ui/react-dropdown-menu";
import * as RadixPopover from "@radix-ui/react-popover";
import { AlertCircle, Check, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { create } from "zustand";
import { cn } from "@/lib/utils";
import { Modal } from "./modal";

// ---------------------------------------------------------------------------
// Button / IconButton
// ---------------------------------------------------------------------------

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export type ButtonSize = "sm" | "md" | "lg";

const variantClass: Record<ButtonVariant, string> = {
  primary: "nova-btn-primary",
  secondary: "nova-btn-secondary",
  ghost: "nova-btn-ghost",
  danger: "nova-btn-danger",
  outline: "nova-btn-outline",
};
const sizeClass: Record<ButtonSize, string> = { sm: "nova-btn-sm", md: "", lg: "nova-btn-lg" };

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: ButtonVariant;
    size?: ButtonSize;
    loading?: boolean;
    icon?: ReactNode;
  }
>(function Button(
  { variant = "primary", size = "md", loading, icon, children, className, disabled, type = "button", ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn("nova-btn", variantClass[variant], sizeClass[size], className)}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
});

export function Tooltip({
  content,
  children,
  side = "top",
}: {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
}) {
  if (!content) return <>{children}</>;
  return (
    <RadixTooltip.Provider delayDuration={350}>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            sideOffset={6}
            collisionPadding={8}
            className="nova-tooltip motion-popover-panel"
          >
            {content}
            <RadixTooltip.Arrow className="fill-[#111827]" width={8} height={4} />
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    label: string;
    tooltip?: string;
    variant?: ButtonVariant;
    size?: "sm" | "md";
  }
>(function IconButton({ label, tooltip, variant = "ghost", size = "md", className, children, ...rest }, ref) {
  const button = (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={tooltip ?? label}
      className={cn(
        "nova-btn shrink-0 rounded-full p-0",
        variantClass[variant],
        size === "sm" ? "h-8 w-8 min-h-0" : "h-10 w-10 min-h-0",
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
  return tooltip ? <Tooltip content={tooltip}>{button}</Tooltip> : button;
});

// ---------------------------------------------------------------------------
// Empty / loading states
// ---------------------------------------------------------------------------

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 px-6 py-10 text-center", className)}>
      {icon && (
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-app bg-secondary text-secondary">
          {icon}
        </div>
      )}
      <h3 className="text-base font-semibold text-main">{title}</h3>
      {description && <p className="max-w-sm text-sm text-secondary">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function LoadingState({ label = "Loading…", className }: { label?: string; className?: string }) {
  return (
    <div role="status" aria-live="polite" className={cn("flex items-center justify-center gap-2 py-10 text-sm text-secondary", className)}>
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      {label}
    </div>
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2 px-2 py-2" aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-1 py-1.5">
          <div className="skeleton h-11 w-11 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <div className="skeleton h-3 w-2/3" />
            <div className="skeleton h-2.5 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ConfirmDialog
// ---------------------------------------------------------------------------

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  pending = false,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  pending?: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const working = pending || busy;
  return (
    <Modal open={open} onClose={() => !working && onClose()} label={title} panelClassName="max-w-sm p-5" dismissible={!working}>
      <h2 className="text-base font-semibold text-main">{title}</h2>
      <p className="mt-2 text-sm leading-relaxed text-secondary">{message}</p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose} disabled={working}>
          {cancelLabel}
        </Button>
        <Button
          variant={danger ? "danger" : "primary"}
          disabled={working}
          loading={working}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
            } finally {
              setBusy(false);
            }
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Toast store + viewport
// ---------------------------------------------------------------------------

export type ToastTone = "info" | "success" | "error";
export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
  duration: number;
}

interface ToastStore {
  toasts: ToastItem[];
  push: (input: { title: string; description?: string; tone?: ToastTone; duration?: number }) => string;
  dismiss: (id: string) => void;
}

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  push: (input) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const item: ToastItem = {
      id,
      title: input.title,
      description: input.description,
      tone: input.tone ?? "info",
      duration: input.duration ?? 4000,
    };
    set((s) => ({ toasts: [...s.toasts.slice(-3), item] }));
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export function toast(input: { title: string; description?: string; tone?: ToastTone; duration?: number }) {
  return useToastStore.getState().push(input);
}

export function ToastViewport() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  useEffect(() => {
    if (toasts.length === 0) return;
    const timers = toasts.map((item) => setTimeout(() => dismiss(item.id), item.duration));
    return () => timers.forEach(clearTimeout);
  }, [toasts, dismiss]);
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      aria-label="Notifications"
      className="pointer-events-none fixed inset-x-0 top-3 z-[80] flex flex-col items-center gap-2 px-3 md:inset-x-auto md:end-4 md:items-end"
    >
      {toasts.map((item) => (
        <div
          key={item.id}
          role={item.tone === "error" ? "alert" : "status"}
          className="nova-elevated pointer-events-auto flex w-full max-w-sm items-start gap-2 rounded-2xl border border-app bg-app px-3 py-2.5 text-sm shadow-lg"
        >
          {item.tone === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
          ) : item.tone === "error" ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <p className="font-medium text-main">{item.title}</p>
            {item.description && <p className="mt-0.5 text-xs text-secondary">{item.description}</p>}
          </div>
          <button
            type="button"
            onClick={() => dismiss(item.id)}
            aria-label="Dismiss notification"
            className="rounded-md p-0.5 text-secondary hover:bg-tertiary hover:text-main"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// DropdownMenu / ContextMenu / Popover wrappers (Radix)
// ---------------------------------------------------------------------------

export interface MenuAction {
  key: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export function DropdownMenu({
  trigger,
  actions,
  label = "Actions",
  align = "end",
}: {
  trigger: ReactNode;
  actions: MenuAction[];
  label?: string;
  align?: "start" | "center" | "end";
}) {
  return (
    <RadixDropdown.Root>
      <RadixDropdown.Trigger asChild>{trigger}</RadixDropdown.Trigger>
      <RadixDropdown.Portal>
        <RadixDropdown.Content
          align={align}
          sideOffset={6}
          collisionPadding={8}
          aria-label={label}
          className="nova-menu-panel motion-popover-panel z-[70]"
        >
          {actions.map((action) => (
            <div key={action.key}>
              {action.separatorBefore && <RadixDropdown.Separator className="my-1 h-px bg-[var(--border)]" />}
              <RadixDropdown.Item
                disabled={action.disabled}
                onSelect={(event) => {
                  event.preventDefault();
                  action.onSelect();
                }}
                className={cn(
                  "nova-menu-item cursor-pointer outline-none",
                  action.danger ? "text-danger" : "",
                  action.disabled ? "opacity-40" : ""
                )}
              >
                {action.icon && <span className="shrink-0 text-secondary">{action.icon}</span>}
                <span className="min-w-0 truncate">{action.label}</span>
              </RadixDropdown.Item>
            </div>
          ))}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  );
}

/** Popover wrapper for small anchored surfaces (emoji picker, quick filters). */
export function Popover({
  open,
  onOpenChange,
  trigger,
  children,
  align = "end",
  className,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
}) {
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align={align}
          sideOffset={8}
          collisionPadding={8}
          className={cn(
            "nova-menu-panel motion-popover-panel z-[70] outline-none",
            className
          )}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

/** Hook for long-press gestures on touch devices (accessible fallback is the explicit action button). */
export function useLongPress(onLongPress: () => void, ms = 500) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  useEffect(() => clear, [clear]);
  return {
    onTouchStart: () => {
      clear();
      timer.current = setTimeout(onLongPress, ms);
    },
    onTouchEnd: clear,
    onTouchMove: clear,
    onTouchCancel: clear,
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      onLongPress();
    },
  };
}

/** Visually hidden live region for screen-reader status updates. */
export function LiveStatus({ message }: { message: string | null }) {
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {message ?? ""}
    </span>
  );
}

/** Small inline check icon used by selection menus. */
export function MenuCheck({ checked }: { checked?: boolean }) {
  return checked ? <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" /> : <span className="h-3.5 w-3.5" />;
}
