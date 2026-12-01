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
import { CloseIcon } from "./icons";

/**
 * §5 Toast states: success auto-dismisses after 4s; error persists until
 * dismissed and carries Retry when the action is retryable. Position:
 * bottom-right desktop / top mobile (§5); motion via the Fade primitive only
 * (rule 5). Provider mounts per screen (list, detail, wizard).
 */

export type ToastItem = {
  id: number;
  kind: "success" | "error";
  message: string;
  retry?: () => void;
};

const ToastContext = createContext<{
  show: (toast: Omit<ToastItem, "id">) => void;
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
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ show }}>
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
  const t = useTranslations("contacts.toasts");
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
                  className="h-8 shrink-0 rounded-sm px-2 text-sm font-medium underline transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  {t("retry")}
                </button>
              ) : null}
              <button
                type="button"
                aria-label={t("dismiss")}
                onClick={() => onDismiss(toast.id)}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-sm text-current transition-colors duration-(--dur-fast) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>
          </Fade>
        ))}
      </AnimatePresence>
    </div>
  );
}
