import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Inter, Noto_Sans_Bengali } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { APP_NAME } from "@/lib/brand";
import { THEME_STORAGE_KEY } from "@/lib/theme";
import SessionBridge from "@/components/session-bridge";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const notoBengali = Noto_Sans_Bengali({
  subsets: ["bengali", "latin"],
  variable: "--font-noto-bengali",
});

// Pre-paint .dark application (no FOUC). Must stay in sync with the zustand
// persist shape in lib/theme.ts: { state: { theme }, version }.
const themeInit = `(function(){try{var s=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)});var t=s?JSON.parse(s).state.theme:null;var d=t?t==="dark":matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.classList.toggle("dark",d)}catch(e){}})()`;

export const metadata: Metadata = {
  title: APP_NAME,
  manifest: "/manifest.json", // P3.16 PWA (02_AppFlow §2: public, never auth-gated)
};

// §1 light values (brand fill / surface-0) — cited, not invented.
export const viewport: Viewport = {
  themeColor: "#15803D",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const locale = await getLocale();
  const messages = await getMessages();

  return (
    <html lang={locale} suppressHydrationWarning>
      <body
        className={`${inter.variable} ${notoBengali.variable} bg-surface-0 font-sans text-ink antialiased`}
      >
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
        <SessionBridge />
        <NextIntlClientProvider
          locale={locale}
          messages={messages}
          timeZone="Asia/Dhaka"
        >
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
