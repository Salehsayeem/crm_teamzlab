import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Picks up ./i18n/request.ts (non-segment locale setup, FR-105).
const withNextIntl = createNextIntlPlugin();

const nextConfig: NextConfig = {
  // Dev-only: the <nextjs-portal> indicator badge sits bottom-left and
  // intercepts Playwright clicks on the collapsed rail's expand control
  // (shell.spec.ts:56). Boolean `devIndicators: false` is not schema-valid
  // for next 15.1.3 (zod config schema + NextConfig type are object-only).
  devIndicators: { appIsrStatus: false, buildActivity: false },
};

export default withNextIntl(nextConfig);
