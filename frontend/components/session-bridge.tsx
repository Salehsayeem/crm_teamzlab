"use client";

import { useEffect } from "react";
import { connectSession } from "@/lib/session";

/**
 * Mounts once (root layout): plugs the persisted session store into the API
 * client — bearer source, silent-refresh rotation, and the 401-dead branch
 * (clear + route to /login). Renders nothing.
 */
export default function SessionBridge() {
  useEffect(() => {
    connectSession();
  }, []);
  return null;
}
