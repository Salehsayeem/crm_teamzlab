"use client";

import { useTranslations } from "next-intl";
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, Fade } from "@/components/motion";

/**
 * The ONE shared §5 toast (P3.9, unified in P3.17; 03_UI_Spec §5): success
 * auto-dismisses after 4s, ERROR PERSISTS until dismissed and carries Retry
 * when the action is retryable. A success may carry ONE transient `action`
 * (the P3.17 undo affordance — e.g. Today's completed-activity undo); the
 * 4s auto-dismiss window is its lifetime, matching the undo semantics.
 * Bottom-right desktop / top mobile; motion via primitives only. All
 * controls meet §3's 44px minimum. Every toast-worthy surface routes here.
 */

export type ToastItem = {
  id: number;
  kind: "success" | "error";
  message: string;
  retry?: () => void;
  /** Transient success action (e.g. undo); lives inside the 4s window. */
  action?: { label: string; onAction: () => void };
};

const ToastContext = createContext<{
  /** Returns the toast id so callers can dismiss their own error toasts. */
  show: (toast: Omit<ToastItem, "id">) => number;
  dismiss: (id: number) => void;
} | null>(null);

const SUCCESS_AUTO_DISMISS_MS = 4000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
  }, []);

  const show = useCallback(
    (toast: Omit<ToastItem, "id">) => {
      const id = nextId.current++;
      setToasts((ts) => [...ts, { ...toast, id }]);
      if (toast.kind === "success") {
        setTimeout(() => dismiss(id), SUCCESS_AUTO_DISMISS_MS);
      }
      return id;
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ show, dismiss }}>
      {children}
      <ToastList toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast outside ToastProvider");
  return ctx;
}

/** Presentational list (statically testable). */
export function ToastList({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  const t = useTranslations("toast");
  return (
    <div
      aria-live="polite"
      className="fixed inset-x-4 top-20 z-(--z-toast) flex flex-col gap-2 sm:inset-x-auto sm:bottom-6 sm:right-6 sm:top-auto"
    >
      <AnimatePresence>
        {toasts.map((toast) => (
          <Fade key={toast.id}>
            <div
              role={toast.kind === "error" ? "alert" : "status"}
              className={`flex items-start gap-2 rounded-sm border p-3 text-sm shadow-md ${
                toast.kind === "error"
                  ? // Dark: §1 has no danger-soft row — P3.5 ruling treatment.
                    "border-danger bg-danger-soft text-danger-soft-text dark:border-border dark:bg-surface-1 dark:text-danger-text"
                  : "border-border bg-surface-1 text-ink"
              }`}
            >
              <p className="min-w-0 flex-1">{toast.message}</p>
              {toast.retry ? (
                <button
                  type="button"
                  onClick={toast.retry}
                  className="h-11 shrink-0 self-center rounded-sm px-3 text-sm font-medium underline transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("retry")}
                </button>
              ) : null}
              {toast.action ? (
                <button
                  type="button"
                  onClick={toast.action.onAction}
                  className="h-11 shrink-0 self-center rounded-sm px-3 text-sm font-medium underline transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {toast.action.label}
              </button>
              ) : null}
              <button
                type="button"
                aria-label={t("dismiss")}
                onClick={() => onDismiss(toast.id)}
                className="grid h-11 w-11 shrink-0 self-center place-items-center rounded-sm text-current transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                ×
              </button>
            </div>
          </Fade>
        ))}
      </AnimatePresence>
    </div>
  );
}
