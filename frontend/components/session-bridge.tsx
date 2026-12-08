"use client";

import { useEffect } from "react";
import { connectSession } from "@/lib/session";
import { registerServiceWorker } from "@/lib/sw-register";

/**
 * Mounts once (root layout): plugs the persisted session store into the API
 * client — bearer source, silent-refresh rotation, and the 401-dead branch
 * (clear + route to /login). Also registers the P3.16 service worker
 * (production builds only; failure swallowed — the app never breaks).
 * Renders nothing.
 */
export default function SessionBridge() {
  useEffect(() => {
    connectSession();
    registerServiceWorker(); // production-build only, failure swallowed
  }, []);
  return null;
}
