import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Picks up ./i18n/request.ts (non-segment locale setup, FR-105).
const withNextIntl = createNextIntlPlugin();

const nextConfig: NextConfig = {};

export default withNextIntl(nextConfig);
