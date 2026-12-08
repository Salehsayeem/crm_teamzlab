import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import InboxView, { EntryRow } from "@/components/features/inbox/inbox-view";
import CaptureDialog from "@/components/features/inbox/capture-dialog";
import ThreadPanel from "@/components/features/inbox/thread-panel";
import { useSessionStore } from "@/lib/session";
import type { InboxEntry, InboxListPage, ThreadPage } from "@/lib/api/inbox";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

const entry: InboxEntry = {
  id: "e1",
  status: "new",
  suggested_name: "Suggested name",
  snippet: "pipe leaking",
  contact_id: "c1",
  contact_name: "Rahim",
  contact_phone: "+8801700000000",
  message_id: "m1",
  created_at: "2026-12-07T10:00:00Z",
};

const tmsg = (id: string, direction: string, body: string): ThreadPage["items"][number] =>
  ({
    id,
    direction,
    body,
    status: direction === "out" ? "sent" : "received",
    template_name: null,
    sent_at: "2026-12-07T10:00:00Z",
    created_at: "2026-12-07T10:00:00Z",
  }) as ThreadPage["items"][number];

function intl(node: React.ReactElement): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
      {node}
    </NextIntlClientProvider>,
  );
}

function renderView(qc: QueryClient): string {
  return intl(
    <QueryClientProvider client={qc}>
      <InboxView />
    </QueryClientProvider>,
  );
}

function listQc(page: InboxListPage): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  qc.setQueryData(["inbox", "new"], { pages: [page], pageParams: [null] });
  return qc;
}

function erroredQc(key: readonly unknown[], code: string): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  qc.getQueryCache()
    .build(qc, { queryKey: key })
    .setState({ status: "error", error: new Error(code), fetchStatus: "idle" });
  return qc;
}

function threadQc(page: ThreadPage): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  qc.setQueryData(["inbox-thread", "e1"], { pages: [page], pageParams: [null] });
  return qc;
}

function withRole<T>(role: string | null, fn: () => T): T {
  useSessionStore.setState({
    token: "t",
    user: role === null ? null : { userId: "u1", workspaceId: "w1", role },
  });
  try {
    return fn();
  } finally {
    useSessionStore.setState({ token: null, user: null });
  }
}

afterEach(() => {
  useSessionStore.setState({ token: null, user: null });
});

describe("inbox list §4 states", () => {
  it("failed first fetch -> error banner with Retry, never the teaching empty", () => {
    const html = withRole("owner", () =>
      renderView(erroredQc(["inbox", "new"], "ERR_SERVER")),
    );
    expect(html).toContain("Something went wrong - try again.");
    expect(html).toContain("Retry");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("No new leads");
  });

  it("list 403 -> the shared permission-denied panel (what's needed + who to ask)", () => {
    const html = withRole("member", () =>
      renderView(erroredQc(["inbox", "new"], "ERR_FORBIDDEN")),
    );
    expect(html).toContain("Permission needed");
    expect(html).toContain("ERR_FORBIDDEN");
  });

  it("success with zero rows -> per-tab teaching empty with one primary action", () => {
    const qc = listQc({ items: [], next_cursor: null });
    const html = withRole("owner", () => renderView(qc));
    expect(html).toContain("No new leads");
    expect(html).toContain("Refresh");
    // state exclusivity: no alert while data is loaded
    expect(html).not.toContain('role="alert"');
  });

  it("renders rows with the capture chip + triage chips for writers (EntryRow, prop-driven)", () => {
    // Static SSR reads the zustand SERVER snapshot (getInitialState), so the
    // role gate is asserted through the pure mirror (model tests) and this
    // prop-driven row render; a backend 403 still renders the shared panel.
    const html = intl(
      <EntryRow
        entry={entry}
        canTriage
        onOpen={() => {}}
        onConvertOpen={() => {}}
        onResolve={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(html).toContain("Rahim");
    expect(html).toContain("pipe leaking");
    expect(html).toContain("Create deal");
    expect(html).toContain("Mark handled");
    expect(html).toContain("Dismiss");
  });

  it("keyset continuation renders Load more", () => {
    const qc = listQc({ items: [entry], next_cursor: "cur-2" });
    const html = withRole("owner", () => renderView(qc));
    expect(html).toContain("Load more");
  });

  it("viewer/unset roles keep the read-only inbox: rows visible, triage affordances hidden", () => {
    const qc = listQc({ items: [entry], next_cursor: null });
    // Static SSR reads the zustand server snapshot (initial state) — this
    // asserts the deny-by-default branch; the four-role table lives in the
    // model tests. Chip labels are asserted via aria-label to avoid the
    // "Dismissed" tab-label substring collision.
    const html = withRole(null, () => renderView(qc));
    expect(html).toContain("Rahim");
    expect(html).not.toContain('aria-label="Dismiss"');
    expect(html).not.toContain('aria-label="Mark handled"');
  });

  it("renders the triage tabs mapping 1:1 to the API status enum", () => {
    const qc = listQc({ items: [], next_cursor: null });
    const html = withRole("owner", () => renderView(qc));
    expect(html).toContain("New");
    expect(html).toContain("Handled");
    expect(html).toContain("Dismissed");
  });
});

describe("capture-to-deal chip dialog (FR-503)", () => {
  it("prefills the SERVER suggestion, editable, never labeled AI", () => {
    const html = intl(
      <CaptureDialog
        entry={entry}
        onConvert={async () => ({ ok: false, code: "ERR_HTTP" })}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Create a deal from this chat");
    expect(html).toContain('value="Suggested name"');
    expect(html).toContain("Suggested from the chat - edit it if needed.");
    expect(html).toContain('maxLength="200"'); // ConvertIn mirror (React SSR attr casing)
    expect(html).not.toContain("AI");
  });

  it("no-park hint when the server sent no suggestion", () => {
    const bare = { ...entry, suggested_name: null };
    const html = intl(
      <CaptureDialog
        entry={bare}
        onConvert={async () => ({ ok: false, code: "ERR_HTTP" })}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Leave blank to use the phone number as the deal name.");
  });
});

describe("thread panel (FR-502)", () => {
  const page: ThreadPage = {
    items: [tmsg("m3", "in", "oldest-first check"), tmsg("m2", "out", "middle"), tmsg("m1", "in", "newest")],
    next_cursor: null,
  };
  // payload arrives newest-first: [m3, m2, m1]

  it("reverses the newest-first payload: chat reads oldest at top", () => {
    // items ordered newest-first from the API; display must flip
    const flipped: ThreadPage = {
      items: [tmsg("m1", "in", "first"), tmsg("m2", "out", "second"), tmsg("m3", "in", "third")],
      next_cursor: null,
    };
    // payload [m1, m2, m3] is newest-first => m3 is the oldest => display [m3, m2, m1]
    const html = intl(
      <QueryClientProvider client={threadQc(flipped)}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(html.indexOf("third")).toBeLessThan(html.indexOf("second"));
    expect(html.indexOf("second")).toBeLessThan(html.indexOf("first"));
  });

  it("outbound bubbles align right; direction labels are present for SRs", () => {
    const html = intl(
      <QueryClientProvider client={threadQc(page)}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(html).toContain("justify-end");
    expect(html).toContain("justify-start");
    expect(html).toContain("Sent message");
    expect(html).toContain("Received message");
  });

  it("load-older renders when a continuation cursor exists", () => {
    const more: ThreadPage = { items: [tmsg("m1", "in", "x")], next_cursor: "cur-old" };
    const html = intl(
      <QueryClientProvider client={threadQc(more)}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(html).toContain("Load older messages");
  });

  it("empty thread -> honest copy", () => {
    const empty: ThreadPage = { items: [], next_cursor: null };
    const html = intl(
      <QueryClientProvider client={threadQc(empty)}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(html).toContain("No messages in this conversation yet.");
  });

  it("thread fetch error -> Retry banner; 404 -> no Retry (not retryable)", () => {
    const html = intl(
      <QueryClientProvider client={erroredQc(["inbox-thread", "e1"], "ERR_SERVER")}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Retry");

    const notFound = intl(
      <QueryClientProvider client={erroredQc(["inbox-thread", "e1"], "ERR_NOT_FOUND")}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(notFound).toContain("This conversation is no longer available.");
    expect(notFound).not.toContain("Retry");
  });

  it("thread 403 -> the shared permission-denied panel", () => {
    const html = intl(
      <QueryClientProvider client={erroredQc(["inbox-thread", "e1"], "ERR_FORBIDDEN")}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(html).toContain("Permission needed");
    expect(html).toContain("ERR_FORBIDDEN");
  });

  it("composer renders for writers, hidden for read-only roles", () => {
    const html = intl(
      <QueryClientProvider client={threadQc(page)}>
        <ThreadPanel entry={entry} canSend />
      </QueryClientProvider>,
    );
    expect(html).toContain("Write a reply");
    expect(html).toContain("Send");

    const readOnly = intl(
      <QueryClientProvider client={threadQc(page)}>
        <ThreadPanel entry={entry} canSend={false} />
      </QueryClientProvider>,
    );
    expect(readOnly).not.toContain("Write a reply");
  });
});
