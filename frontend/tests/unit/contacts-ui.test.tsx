import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import bn from "@/messages/bn.json";
import ContactsView, {
  filtersFromParams,
  filtersToSearchParams,
} from "@/components/features/contacts/contacts-view";
import { affordancesFor } from "@/components/features/contacts/affordances";
import { Badge, EmptyState } from "@/components/ui";
import { ToastList } from "@/components/shell/toast";
import {
  initialWizardState,
  splitJobErrors,
  wizardReducer,
} from "@/components/features/contacts/wizard-machine";
import { MERGED_MARKER } from "@/lib/api/imports";
import type { ContactListPage } from "@/lib/api/contacts";
import type { ReactElement } from "react";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

// ContactsView reads the router (URL-filter effect) and the search params.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

function render(node: ReactElement, messages: object = en): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={messages as never}>
      {node}
    </NextIntlClientProvider>,
  );
}

describe("affordances mirror (FR-901 over the session role — 4-role table)", () => {
  it.each([
    ["owner", { canRead: true, canWrite: true, canImport: true, canExport: true, canManageViews: true }],
    ["admin", { canRead: true, canWrite: true, canImport: true, canExport: true, canManageViews: true }],
    ["member", { canRead: true, canWrite: true, canImport: true, canExport: true, canManageViews: true }],
    ["viewer", { canRead: true, canWrite: false, canImport: false, canExport: true, canManageViews: true }],
    [null, { canRead: false, canWrite: false, canImport: false, canExport: false, canManageViews: false }],
    ["ghost", { canRead: false, canWrite: false, canImport: false, canExport: false, canManageViews: false }],
  ])("role %j -> %j", (role, expected) => {
    expect(affordancesFor(role as string | null)).toEqual(expected);
  });
});

describe("URL filter round-trip (02_AppFlow §6 back-preserves-filters)", () => {
  it("filters <-> search params", () => {
    const f = { query: "ra", owner_id: "u1", tag: "vip" };
    const sp = filtersToSearchParams(f);
    expect(sp.toString()).toBe("q=ra&owner=u1&tag=vip");
    expect(filtersFromParams(sp)).toEqual(f);
    expect(filtersToSearchParams({ query: "", owner_id: "", tag: "" }).toString()).toBe("");
  });
});

describe("empty state teaches with exactly one primary action (FR-1003)", () => {
  it("icon + copy + one action button", () => {
    const html = render(
      <EmptyState
        icon={<span>i</span>}
        title="No contacts yet"
        body="Import from Excel."
        action="Import contacts"
        onAction={() => {}}
      />,
    );
    expect(html).toContain("No contacts yet");
    expect(html).toContain("Import from Excel.");
    const buttons = html.match(/<button/g) ?? [];
    expect(buttons.length).toBe(1);
  });
});

describe("badge dark-safety (§1 gap keeps the P3.5 ruling treatment)", () => {
  it("danger badge uses surface-2 + danger-text in dark, soft hex only in light", () => {
    const html = render(<Badge variant="danger">x</Badge>);
    expect(html).toContain("dark:bg-surface-2");
    expect(html).toContain("dark:text-danger-text");
    expect(html).toContain("bg-danger-soft");
  });
});

describe("toast: error persists with Retry; success is plain status", () => {
  it("renders retry for retryable errors and dismiss for all", () => {
    const html = render(
      <ToastList
        toasts={[
          { id: 1, kind: "error", message: "boom", retry: () => {} },
          { id: 2, kind: "success", message: "ok" },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(html).toContain("boom");
    expect(html).toContain("Retry");
    expect(html).toContain('role="alert"');
    expect(html).toContain('role="status"');
  });
});

describe("fill-blanks-only merge copy (no overwrite wording anywhere, en+bn)", () => {
  const scan = (catalog: Record<string, unknown>): string[] => {
    const out: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (typeof node === "string") out.push(`${path}=${node}`);
      else if (node && typeof node === "object")
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, `${path}.${k}`);
    };
    for (const ns of ["contacts", "imports"]) walk((catalog as never)[ns], ns);
    return out;
  };
  const FORBIDDEN = ["overwrit", "overwrite", "ওভাররাইট", "লিখে দেবে", "replac"];

  it("en + bn catalogs never promise overwriting existing values", () => {
    for (const catalog of [en, bn] as const) {
      for (const line of scan(catalog as never)) {
        for (const word of FORBIDDEN) {
          expect(line.toLowerCase().includes(word.toLowerCase())).toBe(false);
        }
      }
    }
  });

  it("the merge hint states the fill-blanks contract verbatim (en)", () => {
    const dupHint = ((en as never as { imports: { dupHint: Record<string, string> } }).imports).dupHint.merge;
    expect(dupHint).toContain("Only empty fields");
    expect(dupHint).toContain("Nothing that is already filled is ever changed");
  });

  it("merged rows classify as outcomes, not failures", () => {
    const { merged, failures } = splitJobErrors([
      { row_number: 1, column_name: null, error_code: MERGED_MARKER, raw_value: "c9" },
      { row_number: 2, column_name: "name", error_code: "ERR_NAME_REQUIRED", raw_value: "" },
    ]);
    expect(merged.length).toBe(1);
    expect(failures.length).toBe(1);
    void initialWizardState;
    void wizardReducer;
  });
});

/**
 * FE-1 (P4.1 wave 2): the /app/contacts deep-link crash was a THROW on the
 * first render — useToast() consumed in ContactsViewInner while the only
 * ToastProvider mounted inside that same component's own return. A static
 * render of the DEFAULT EXPORT (no external ToastProvider — the page mounts
 * exactly this) reproduces it: pre-fix this threw "useToast outside
 * ToastProvider" before producing any markup.
 */
describe("ContactsView default-export mount (FE-1 provider placement)", () => {
  const PAGE: ContactListPage = {
    items: [
      {
        id: "c-fe1",
        name: "FE1SMOKE-rahim",
        primary_phone: "01700000001",
        secondary_phone: null,
        email: null,
        address: null,
        company_id: null,
        owner_id: null,
        tags: [],
        custom: {},
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T10:00:00Z",
        deleted_at: null,
      },
    ],
    next_cursor: null,
  };

  function renderContactsView(): string {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    qc.setQueryData(["contacts", "", "", ""], {
      pages: [PAGE],
      pageParams: [null],
    });
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
          <ContactsView />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
  }

  it("mounts with no external ToastProvider and does not throw; seeded row renders", () => {
    const html = renderContactsView();
    expect(html).toContain("FE1SMOKE-rahim");
    expect(html).toContain("contacts-search");
  });
});
