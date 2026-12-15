"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Fade } from "@/components/motion";
import { APP_NAME } from "@/lib/brand";

/**
 * Android install affordance (P3.16, TECH §8): a small shell chip shown ONLY
 * while a deferred `beforeinstallprompt` event is in hand and display-mode is
 * not standalone (honest states — never a fake Install button when the event
 * never fired). Tap → event.prompt(); `appinstalled` or dismissal hides it.
 * No iOS surface: no beforeinstallprompt equivalent, no A2HS instructions
 * (TECH §8 scope is Android; the iOS degrade paths belong to the push task).
 */

export type InstallEvent = {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/** Pure + table-tested: the affordance shows ONLY on this exact combination. */
export function installDecision(hasEvent: boolean, standalone: boolean): boolean {
  return hasEvent && !standalone;
}

export default function InstallPrompt() {
  const t = useTranslations("install");
  const [evt, setEvt] = useState<InstallEvent | null>(null);
  const [standalone, setStandalone] = useState(true);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(display-mode: standalone)").matches) return; // already installed — honest hidden state
    setStandalone(false);
    const onBip = (e: Event) => {
      e.preventDefault(); // keep the deferred event from auto-prompting
      setEvt(e as unknown as InstallEvent);
    };
    window.addEventListener("beforeinstallprompt", onBip);
    const onInstalled = () => {
      setEvt(null);
      setDismissed(false);
    };
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBip);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  function install() {
    if (!evt) return; // never render → never prompt without the event
    void evt.prompt();
    setEvt(null); // the event is single-shot — consumed on tap
  }

  const show = installDecision(evt !== null, standalone || dismissed);
  if (!show) return null;
  return (
    <Fade>
      <div className="flex items-center gap-2 border-b border-border bg-surface-1 px-4 py-2 text-sm text-ink">
        <span className="min-w-0 flex-1">{t("prompt", { name: APP_NAME })}</span>
        <button type="button" onClick={install} className="h-11 shrink-0 rounded-sm bg-brand px-3 text-sm font-medium text-white transition-colors duration-(--dur-fast) hover:bg-brand-hover">{t("install")}</button>
        <button type="button" aria-label={t("dismiss")} onClick={() => setDismissed(true)} className="grid h-11 w-11 shrink-0 place-items-center rounded-sm text-ink-muted transition-colors duration-(--dur-fast) hover:bg-surface-2">
          ×
        </button>
      </div>
    </Fade>
  );
}
