import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import bn from "@/messages/bn.json";
import en from "@/messages/en.json";
import OfflineBanner, {
  bannerView,
  type BannerInput,
} from "@/components/shell/offline-banner";

const base: BannerInput = {
  offline: false,
  flushing: false,
  queuedCount: 0,
  failedCount: 0,
  showFlushed: false,
  flushedCount: null,
  failedDismissedFor: 0,
};

const input = (over: Partial<BannerInput>): BannerInput => ({ ...base, ...over });

function render(input: BannerInput, locale: "bn" | "en" = "en"): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} timeZone="Asia/Dhaka" messages={(locale === "bn" ? bn : en) as never}>
      <OfflineBanner input={input} />
    </NextIntlClientProvider>,
  );
}

describe("bannerView — state precedence table (03_UI_Spec §5 semantics)", () => {
  it.each([
    ["flushing wins over everything", input({ flushing: true, queuedCount: 2, failedCount: 1, offline: true }), "flushing"],
    ["failed over queued", input({ failedCount: 1, queuedCount: 3 }), "failed"],
    ["queued when nothing failed", input({ queuedCount: 3 }), "queued"],
    ["flushed transient", input({ showFlushed: true, flushedCount: 2 }), "flushed"],
    ["offline copy last", input({ offline: true }), "offline"],
    ["online + empty → nothing", base, null],
    ["dismissed failure stays hidden", input({ failedCount: 2, failedDismissedFor: 2, queuedCount: 0 }), null],
    ["next failure after dismissal re-shows", input({ failedCount: 3, failedDismissedFor: 2 }), "failed"],
  ])("%s", (_name, value, expected) => {
    const view = bannerView(value);
    expect(view?.kind ?? null).toBe(expected);
  });

  it("flushed carries the flushed count", () => {
    expect(bannerView(input({ showFlushed: true, flushedCount: 4 }))?.count).toBe(4);
  });
});

describe("OfflineBanner renders all states in bn + en (local digits, no hardcoded digits)", () => {
  it("offline state: honest copy, both locales", () => {
    const enHtml = render(input({ offline: true }), "en");
    expect(enHtml).toContain("Offline");
    expect(enHtml).toContain("notes and tasks are saved");
    const bnHtml = render(input({ offline: true }), "bn");
    expect(bnHtml).toContain("অফলাইন");
    expect(bnHtml).toContain("নোট ও টাস্ক সেভ হচ্ছে");
  });

  it("queued state: interpolated localized count", () => {
    const enHtml = render(input({ queuedCount: 2 }), "en");
    expect(enHtml).toContain("2 saved — will send on reconnect");
    const bnHtml = render(input({ queuedCount: 2 }), "bn");
    expect(bnHtml).toContain("২টি সেভ হয়েছে");
    expect(bnHtml).not.toContain("2 saved");
  });

  it("flushing state", () => {
    expect(render(input({ flushing: true }), "en")).toContain("Sending saved items");
    expect(render(input({ flushing: true }), "bn")).toContain("পাঠানো হচ্ছে");
  });

  it("flushed state: success copy with count", () => {
    const enHtml = render(input({ showFlushed: true, flushedCount: 3 }), "en");
    expect(enHtml).toContain("3 sent");
    expect(render(input({ showFlushed: true, flushedCount: 3 }), "bn")).toContain("৩টি পাঠানো হয়েছে");
  });

  it("failed state: persists with Retry + dismiss, danger strip", () => {
    const enHtml = render(input({ failedCount: 1 }), "en");
    expect(enHtml).toContain("1 failed to send");
    expect(enHtml).toContain(">Retry<");
    expect(enHtml).toContain('aria-label="Dismiss"');
    const bnHtml = render(input({ failedCount: 1 }), "bn");
    expect(bnHtml).toContain("১টি পাঠানো ব্যর্থ");
    expect(bnHtml).toContain("আবার চেষ্টা করুন");
  });

  it("renders nothing while online with an empty queue", () => {
    expect(render(base)).toBe("");
  });
});
