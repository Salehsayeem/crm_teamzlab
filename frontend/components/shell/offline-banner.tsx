"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Fade } from "@/components/motion";
import { WifiOffIcon } from "./icons";

/**
 * Presence-only browser online/offline signal (02_AppFlow §5's "অফলাইন"
 * line). The queue-backed offline states — SW-cached GETs, mutation replay —
 * are P3.16's boundary; P3.7 builds no service worker and no queue.
 */
export function useOffline(): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const sync = () => setOffline(!navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  return offline;
}

/** Controlled so tests (and P3.16's queue states) can drive it directly. */
export default function OfflineBanner({ offline }: { offline: boolean }) {
  const t = useTranslations("shell.banner");
  if (!offline) return null;
  return (
    <Fade>
      <div
        role="status"
        className="flex items-center gap-2 border-b border-border bg-warn-soft px-4 py-2 text-sm font-medium text-warn-soft-text dark:border-border dark:bg-surface-2 dark:text-warn"
      >
        <WifiOffIcon className="h-4 w-4 shrink-0" />
        {t("offline")}
      </div>
    </Fade>
  );
}
