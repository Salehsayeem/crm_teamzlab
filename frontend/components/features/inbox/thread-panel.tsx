"use client";

import { useTranslations, useLocale } from "next-intl";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useState } from "react";
import PermissionDenied from "@/components/shell/permission-denied";
import { useDelayedShow } from "@/lib/use-delayed-show";
import { formatDateTime } from "@/lib/format";
import {
  BODY_MAX,
  getInboxThread,
  sendInboxMessage,
  type InboxEntry,
  type ThreadPage,
} from "@/lib/api/inbox";
import {
  accumulateThread,
  appendSent,
  messageTime,
  sendBody,
  sendErrorKey,
  threadToChat,
} from "./model";
import ErrorBanner from "./error-banner";
import { Btn } from "@/components/ui";
import { SkeletonThread } from "./ui";

/**
 * WhatsApp thread (FR-502) for an inbox entry: newest-first payload reversed
 * for chat display, cursor "load older" pagination, honest §4 states, and the
 * reply composer. Send failures are honest §4 error states — the offline
 * queued-send and SW cache are P3.16's boundary, NOT built here. The send 404
 * is the no-connected-channel case (whatsapp_service.send_message): honest
 * copy, no connectivity claims (rule 12).
 */

const THREAD_PAGE = 25;

export default function ThreadPanel({
  entry,
  canSend,
  chromeless = false,
}: {
  entry: InboxEntry;
  canSend: boolean;
  /** Inside the mobile sheet the Dialog header carries the title. */
  chromeless?: boolean;
}) {
  const t = useTranslations("inbox");
  const terr = useTranslations("inbox.errors");
  const codeText = (code: string) => (terr.has(code) ? terr(code) : terr("ERR_HTTP"));
  const locale = useLocale() as "bn" | "en";
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const [sendError, setSendError] = useState<{ code: string; retry: () => void } | null>(null);
  const [sending, setSending] = useState(false);

  const thread = useInfiniteQuery({
    queryKey: ["inbox-thread", entry.id],
    queryFn: async ({ pageParam }) => {
      const res = await getInboxThread(entry.id, {
        limit: THREAD_PAGE,
        cursor: pageParam ?? undefined,
      });
      if (!res.ok) throw new Error(res.code);
      return res.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  const showSkeleton = useDelayedShow(thread.isPending);
  const chat = thread.data
    ? threadToChat(accumulateThread(thread.data.pages))
    : [];

  async function runSend() {
    const parsed = sendBody(body);
    if (!parsed.ok) {
      setSendError({ code: "ERR_VALIDATION", retry: () => void runSend() });
      return;
    }
    setSending(true);
    const res = await sendInboxMessage({ contactId: entry.contact_id, body: parsed.value });
    setSending(false);
    if (!res.ok) {
      setSendError({ code: res.code, retry: () => void runSend() });
      return;
    }
    // Queued offline (P3.16): resolve as queued — no false error toast; the
    // text stays in the composer (it has NOT sent yet), the shell banner owns
    // the queued count and will flush on reconnect.
    if ("queued" in res) {
      setSendError(null);
      return;
    }
    setBody("");
    setSendError(null);
    const key = ["inbox-thread", entry.id];
    queryClient.setQueryData(key, (old: InfiniteData<ThreadPage> | undefined) =>
      old ? { ...old, pages: appendSent(old.pages, res.data, parsed.value) } : old,
    );
    void queryClient.invalidateQueries({ queryKey: key });
  }

  const hasOlder = thread.hasNextPage;
  const errorCode = thread.isError ? (thread.error as Error).message : null;
  const threadTitle = entry.contact_name ?? entry.contact_phone ?? t("thread.unnamed");
  const threadErrorText = (code: string) =>
    code === "ERR_NOT_FOUND" ? terr("threadNotFound") : codeText(code);

  const composer = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void runSend();
      }}
      className="mt-4 flex flex-col gap-2 border-t border-border pt-3"
    >
      {sendError?.code === "ERR_FORBIDDEN" ? (
        <div>
          <PermissionDenied code="ERR_FORBIDDEN" />
        </div>
      ) : (
        <>
          {sendError ? (
            <ErrorBanner
              message={codeText(sendErrorKey(sendError.code))}
              retry={sendError.retry}
              onDismiss={() => setSendError(null)}
            />
          ) : null}
          <label htmlFor="inbox-reply" className="sr-only">{t("thread.replyLabel")}</label>
          <textarea
            id="inbox-reply"
            value={body}
            onChange={(e) => { setBody(e.target.value); }}
            maxLength={BODY_MAX}
            placeholder={t("thread.replyLabel")}
            className="min-h-11 w-full rounded-sm border border-border bg-surface-2 px-3 py-2 text-base text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2">
            <Btn type="submit" loading={sending}>{t("thread.send")}</Btn>
          </div>
        </>
      )}
    </form>
  );

  return (
    <section
      aria-label={t("thread.aria")}
      className="flex h-full flex-col rounded-md border border-border bg-surface-1 p-4"
    >
      {chromeless ? null : (
        <header className="flex items-center gap-3 border-b border-border pb-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold text-ink">{threadTitle}</h2>
            {entry.contact_phone ? (
              <p className="text-xs text-ink-muted">{entry.contact_phone}</p>
            ) : null}
          </div>
        </header>
      )}

      {errorCode ? (
        errorCode === "ERR_FORBIDDEN" ? (
          <div className="mt-6">
            <PermissionDenied code={errorCode} />
          </div>
        ) : (
          <div className="mt-6">
            <ErrorBanner
              message={threadErrorText(errorCode)}
              retry={errorCode === "ERR_NOT_FOUND" ? undefined : () => void thread.refetch()}
            />
          </div>
        )
      ) : showSkeleton ? (
        <div className="mt-4"><SkeletonThread /></div>
      ) : (
        <div className="mt-4 flex min-h-0 flex-1 flex-col">
          {hasOlder ? (
            <div className="mb-3 flex justify-center">
              <Btn
                variant="secondary"
                loading={thread.isFetchingNextPage}
                onClick={() => void thread.fetchNextPage()}
              >
                {t("thread.loadOlder")}
              </Btn>
            </div>
          ) : null}
          {chat.length === 0 ? (
            <p className="text-sm text-ink-muted">{t("thread.empty")}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {chat.map((m) => (
                <li
                  key={m.id}
                  className={`flex ${m.direction === "out" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[80%] rounded-md px-3 py-2 ${
                      m.direction === "out"
                        ? "bg-brand-soft text-brand-soft-text"
                        : "bg-surface-2 text-ink"
                    }`}
                  >
                    <span className="sr-only">
                      {m.direction === "out" ? t("thread.sent") : t("thread.received")}
                    </span>
                    {m.template_name ? (
                      <p className="text-xs font-medium opacity-80">{m.template_name}</p>
                    ) : null}
                    <p className="whitespace-pre-line text-sm break-words">
                      {m.body}
                    </p>
                    <p className="mt-1 text-xs opacity-70">
                      {formatDateTime(messageTime(m), locale)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {canSend && thread.isSuccess ? composer : null}
        </div>
      )}
    </section>
  );
}
