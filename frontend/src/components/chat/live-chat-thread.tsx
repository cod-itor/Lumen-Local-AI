"use client";

import { openSettings } from "@/lib/settings-modal";
import { motion } from "motion/react";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "@/components/app/composer";
import { useAttachToDocuments } from "./attach-to-documents";
import { ModelNotice, modelNoticeText, setupErrorText } from "@/components/app/setup-notice";
import { useMessages, useTranslate } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { useChatModel } from "@/lib/chat-model";
import { activePath, deepestLeaf, siblingsOf } from "@/lib/chat-tree";
import { takePendingPrompt } from "@/lib/harness/pending";
import { useHarnessTurn, type TurnFailure } from "@/lib/harness/useHarnessTurn";
import { useSession } from "@/lib/session";
import { featureState, useStatus } from "@/lib/status";
import { loadRules, openRulesPanel, useRules, WEB_SEARCH_RULE } from "@/lib/rules";
import type { ChatDto, ChatMessagesResponse, HarnessTurnRequest, MessageDto, SourceDto } from "@/types/api";
import { riseItem } from "./assistant-answer";
import { LiveAssistantMessage } from "./live-message";
import { SearchApproval } from "./search-approval";
import { LiveReply } from "./web-search-view";
import { ShellRightPanel } from "@/components/app/right-panel";
import { useShell } from "@/components/app/shell-context";
import { useSourcesPanelOpen } from "@/lib/sources-panel-pref";
import { citedSources } from "@/lib/citations";
import { SourcesCard, webSourcesOf, type SourcesEntry } from "./answer-sources";

type Loaded = { messages: MessageDto[]; leaf: string | null };

/** The Chat tab with the real backend (FRONTEND.md §7.3): load the tree, show the active branch, run turns. */
export function LiveChatThread({
  chatId,
  composer,
  header,
  onCite,
  onChat,
}: {
  chatId: string;
  /** Composer overrides (Documents: placeholder, no Search chip, attach button, source picker chip). */
  composer?: Partial<React.ComponentProps<typeof Composer>>;
  /** Shown above the messages (Documents: the "Using n of m materials" pill). */
  header?: React.ReactNode;
  onCite?: (source: SourceDto, passages?: SourceDto[]) => void;
  /** Called with the refreshed chat after each turn (defaults to the Chat-tab history). */
  onChat?: (chat: ChatDto) => void;
}) {
  const router = useRouter();
  const session = useSession();
  const status = useStatus();
  const model = useChatModel();
  const provider = model.kind === "ready" ? model.provider : null;
  const m = useMessages();
  const t = useTranslate();
  const live = m.app.chat.live;
  const [data, setData] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  // Messages a running turn saved: they take the place of text already on screen (the pending question, the streamed
  // answer), so they appear in place instead of playing the entrance again (no fade-out flash, no second rise).
  const [inPlace, setInPlace] = useState<ReadonlySet<string>>(() => new Set());
  const keepInPlace = (id: string) => setInPlace((s) => (s.has(id) ? s : new Set(s).add(id)));
  // General chat: the sources card in the side panel follows the answer being read (Documents keeps inline citations).
  const sideSources = !onCite;
  // General chats: attached files go to Documents (FRONTEND: the chat never answers about a file).
  const attach = useAttachToDocuments();
  const { isDesktop } = useShell();
  const [panelOpen, setPanelOpen] = useSourcesPanelOpen();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoverSource, setHoverSource] = useState<number | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const sourcesId = `chat-sources-${chatId}`;
  const [failure, setFailure] = useState<TurnFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [restore, setRestore] = useState<{ text: string; key: number } | null>(null);
  const rules = useRules();
  useEffect(() => {
    void loadRules();
  }, []);
  const { ui, start, stop, respond, busy } = useHarnessTurn();
  const scrollRef = useRef<HTMLDivElement>(null);
  const showSpeed = session.me?.settings.showSpeedStats ?? true;

  const load = useCallback(async () => {
    try {
      const r = await api.get<ChatMessagesResponse>(`/api/chats/${chatId}/messages`);
      setData({ messages: r.messages, leaf: r.activeLeafId });
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof ApiError ? e : new ApiError(0, "NETWORK_ERROR", ""));
    }
  }, [chatId]);

  const scrollDown = () =>
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }));

  const add = (msg: MessageDto) => {
    setData((d) => (d ? { messages: [...d.messages.filter((x) => x.id !== msg.id), msg], leaf: msg.id } : d));
    scrollDown();
  };

  const run = useCallback(
    async (req: Omit<HarnessTurnRequest, "task" | "providerId" | "chatId">, userText: string | null) => {
      if (!provider) return; // the model notice above the composer says why and what to do
      setFailure(null);
      setNotice(null);
      setPendingUser(userText);
      scrollDown();
      await start(
        { task: "MESSAGE", providerId: provider.id, chatId, ...req },
        {
          onUserMessage: (u) => {
            keepInPlace(u.id);
            setPendingUser(null);
            add(u);
          },
          onAssistantMessage: (msg) => {
            keepInPlace(msg.id);
            setActiveId(msg.id);
            add(msg);
          },
          onReload: () => void load(),
          onFailure: (f) => {
            setPendingUser(null);
            setFailure(f);
            // Refused before the question was saved (e.g. 503 from POST /turns): give the text back to the composer.
            if (!f.userMessageId && userText) setRestore({ text: userText, key: Date.now() });
            if (f.code === "FEATURE_UNAVAILABLE") void status.refresh();
          },
          onCancelled: () => {
            setPendingUser(null);
            setNotice(live.cancelled);
          },
        },
        provider,
      );
      setPendingUser(null);
      api.get<ChatDto>(`/api/chats/${chatId}`).then(onChat ?? session.touchChat).catch(() => undefined);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chatId, provider, start, load, onChat],
  );

  // Load once, then send the prompt typed on /chat (if any).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load().then(() => {
      const p = takePendingPrompt(chatId);
      if (p) void run({ content: p.text, webSearch: p.webSearch }, p.text);
    });
  }, [chatId, load, run]);

  const providerWeb = session.provider?.features.webSearch ?? true;
  /**
   * TURN_ON / VERIFY_WITH_WEB_SEARCH: web search is switched in the Rules panel only, so "Check with web search" shows
   * only while that rule is off and opens the panel; it never turns anything on by itself.
   */
  const webRuleOff =
    composer?.searchWeb !== false &&
    featureState(status, "webSearch") === "ready" &&
    providerWeb &&
    rules.disabled.includes("quality.web_search");

  const path = useMemo(() => (data ? activePath(data.messages, data.leaf) : []), [data]);
  const last = path[path.length - 1];
  const unanswered = last?.role === "USER" ? last : null;

  // Which answer is being read: the one crossing the upper middle of the chat (a band from 30% to 50% of its height).
  // Hysteresis: the current answer stays while it is still in the band, so two short answers in view do not flicker.
  // IntersectionObserver only: no scroll listeners, no layout reads.
  const answerKey = path.filter((x) => x.role === "ASSISTANT").map((x) => x.id).join(",");
  useEffect(() => {
    const root = scrollRef.current;
    if (!sideSources || !root || !answerKey) return;
    const inBand = new Set<string>();
    // The first report after (re)attaching only says where things are: it must not move the card away from the answer
    // that was just written or opened. The card changes when the person scrolls.
    let first = true;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.answerId;
          if (!id) continue;
          if (e.isIntersecting) inBand.add(id);
          else inBand.delete(id);
        }
        if (first) {
          first = false;
          return;
        }
        setActiveId((cur) => {
          if (cur && inBand.has(cur)) return cur;
          const order = Array.from(root.querySelectorAll<HTMLElement>("[data-answer-id]"), (el) => el.dataset.answerId);
          return order.find((id) => id && inBand.has(id)) ?? cur;
        });
      },
      { root, rootMargin: "-30% 0px -50% 0px" },
    );
    root.querySelectorAll("[data-answer-id]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [sideSources, answerKey]);

  const answers = path.filter((x) => x.role === "ASSISTANT");
  const hasWebAnswers = answers.some((x) => citedSources(webSourcesOf(x.meta.sources), x.meta.grounding).length > 0);
  const liveWeb = busy && (!!ui.web || ui.stage === "SEARCHING" || ui.stage === "READING");
  const entryOf = (msg: MessageDto): SourcesEntry => ({
    key: msg.id,
    question: data?.messages.find((x) => x.id === msg.parentId)?.content ?? "",
    // Only the sources the answer cites (numbers in grounding.sentences[].citations); none without grounding.
    sources: citedSources(webSourcesOf(msg.meta.sources), msg.meta.grounding),
    level: msg.meta.grounding?.level ?? null,
  });
  const reading = answers.find((x) => x.id === activeId) ?? answers[answers.length - 1];
  const entry: SourcesEntry | null = liveWeb
    ? { key: "live", question: pendingUser ?? unanswered?.content ?? "", sources: [], level: null, live: { results: ui.web?.results ?? [] } }
    : reading
      ? entryOf(reading)
      : null;
  const showPanel = sideSources && (hasWebAnswers || liveWeb);
  const markFor = (id: string) => (hoverSource != null && entry?.key === id ? hoverSource : null);

  /** The hint under an answer: show that answer's sources (side card on desktop, bottom sheet on a phone). */
  const openSources = (id: string) => {
    setActiveId(id);
    if (isDesktop) setPanelOpen(true);
    else setSheetOpen(true);
    // Opening is the one moment the card is read out: focus moves to it (scrolling never announces it).
    window.setTimeout(() => cardRef.current?.focus({ preventScroll: true }), 60);
  };

  const switchVersion = async (msg: MessageDto, delta: -1 | 1) => {
    if (!data) return;
    const sibs = siblingsOf(data.messages, msg);
    const next = sibs[sibs.findIndex((s) => s.id === msg.id) + delta];
    if (!next) return;
    const leaf = deepestLeaf(data.messages, next.id);
    setData({ ...data, leaf });
    await api.patch(`/api/chats/${chatId}`, { activeLeafId: leaf }).catch(() => undefined);
  };

  if (loadError) {
    return (
      <Centered>
        <p className="text-[14px] text-muted-foreground">{(loadError.status === 404 || loadError.status === 400) ? live.notFound : live.loadFailed}</p>
        <button type="button" onClick={() => ((loadError.status === 404 || loadError.status === 400) ? router.push("/chat") : void load())} className="text-[13px] font-medium underline">
          {(loadError.status === 404 || loadError.status === 400) ? m.app.sidebar.newChat : live.retry}
        </button>
      </Centered>
    );
  }

  const stageLabel =
    ui.phase === "loadingModel"
      ? t("app.chat.live.loadingModel", { pct: String(Math.round((ui.modelProgress?.p ?? 0) * 100)) })
      : ui.retryReason === "EMPTY"
      ? live.tryAgain
      : ui.retryReason === "INVALID"
        ? live.fixing
        : ui.stage && ui.stage !== "GENERATING"
          ? t(`app.chat.live.stages.${ui.stage}`, { detail: ui.stageDetail ?? "" })
          : ui.text
            ? null
            : m.app.chat.thinking;

  return (
    <div className="flex h-full flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none]">
        <motion.div
          initial="hidden"
          animate="show"
          variants={{ show: { transition: { staggerChildren: 0.05 } } }}
          className="mx-auto flex w-[min(var(--chat-width),calc(100%-108px))] flex-col gap-7 pt-3 pb-8 max-sm:w-[calc(100%-32px)]"
        >
          {header}
          {path.map((msg) =>
            msg.role === "USER" ? (
              <Fragment key={msg.id}>
                <UserBubble text={msg.content} appear={!inPlace.has(msg.id)} />
              </Fragment>
            ) : (
              <div key={msg.id} data-answer-id={msg.id} className="w-full">
              <LiveAssistantMessage
                message={msg}
                onShowSources={sideSources ? () => openSources(msg.id) : undefined}
                sourcesId={sideSources ? sourcesId : undefined}
                markCited={sideSources ? markFor(msg.id) : null}
                appear={!inPlace.has(msg.id)}
                busy={busy}
                showSpeed={showSpeed}
                onCite={onCite}
                version={versionOf(data?.messages ?? [], msg)}
                onVersion={(d) => void switchVersion(msg, d)}
                onRegenerate={() => void run({ regenerateOf: msg.id }, null)}
                onWebSearch={webRuleOff ? (e) => openRulesPanel(WEB_SEARCH_RULE, e.currentTarget) : undefined}
              />
              </div>
            ),
          )}
          {pendingUser && <UserBubble text={pendingUser} />}
          {ui.approval ? (
            <SearchApproval query={ui.approval.query} onDecide={respond} onCancel={() => void stop()} />
          ) : (
            busy && <LiveReply ui={ui} stageLabel={stageLabel} />
          )}
          {ui.phase === "loadingModel" && (
            <div className="-mt-4 flex w-full max-w-[360px] flex-col gap-1.5">
              <span className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
                <span
                  className="bg-brand-gradient block h-full origin-left rounded-full transition-transform duration-300 ease-out"
                  style={{ transform: `scaleX(${Math.min(1, Math.max(0, ui.modelProgress?.p ?? 0))})` }}
                />
              </span>
              <span className="text-[12px] text-muted-foreground">{live.loadingModelFirst}</span>
            </div>
          )}
          {!busy && (failure || (unanswered && !pendingUser)) && (
            <motion.div variants={riseItem} className="flex flex-col items-start gap-2">
              <p className="text-[13.5px] text-muted-foreground">
                {notice ??
                  setupErrorText(m.app.setup, failure?.code ?? "", failure?.feature, failure?.reason, status) ??
                  failureText(failure, live)}
              </p>
              {(failure?.code === "PROVIDER_ERROR" || failure?.feature === "hostChat") && (
                <button
                  type="button"
                  onClick={(e) => openSettings("manage-models", e.currentTarget)}
                  className="self-start text-[12.5px] font-medium underline underline-offset-2"
                >
                  {live.checkModels}
                </button>
              )}
              {(failure?.retryable ?? true) && unanswered && (
                <button
                  type="button"
                  onClick={() => void run({ answerOf: unanswered.id }, null)}
                  className="rounded-full border border-border px-3 py-[6px] text-[12.5px] font-medium text-foreground hover:bg-accent"
                >
                  {live.retry}
                </button>
              )}
            </motion.div>
          )}
          {!busy && !failure && !unanswered && notice && <p className="text-[13.5px] text-muted-foreground">{notice}</p>}
        </motion.div>
      </div>

      <div className="mx-auto w-[min(calc(var(--chat-width)+20px),calc(100%-88px))] shrink-0 pt-3 max-sm:w-[calc(100%-16px)]">
        <ModelNotice model={model} className="mb-3" />
        {sideSources && attach.panel}
        <Composer
          placeholder={m.app.chat.followUpPlaceholder}
          onFiles={sideSources ? attach.onFiles : undefined}
          onValueChange={sideSources ? attach.onText : undefined}
          busy={busy}
          canSend={provider !== null}
          waiting={model.kind === "loading"}
          cannotSendReason={modelNoticeText(m.app.setup, model)}
          restore={restore}
          onStop={() => void stop()}
          onSubmit={(text, o) => void run({ content: text, webSearch: o.webSearch && providerWeb }, text)}
          {...composer}
        />
        <p className="mt-[9px] -mb-[5px] text-center text-[11.5px] leading-[14px] text-placeholder">{m.common.aiDisclaimer}</p>
      </div>

      {showPanel && (
        <ShellRightPanel
          open={isDesktop ? panelOpen : sheetOpen}
          width={320}
          label={m.app.chat.sources.panel}
          panelId="chat-sources"
          closeOnEscape={!isDesktop}
          fit
          onClose={() => (isDesktop ? setPanelOpen(false) : setSheetOpen(false))}
        >
          <SourcesCard
            ref={cardRef}
            id={sourcesId}
            entry={entry}
            stageLabel={liveWeb ? stageLabel : null}
            onHover={setHoverSource}
            onClose={() => (isDesktop ? setPanelOpen(false) : setSheetOpen(false))}
          />
        </ShellRightPanel>
      )}
    </div>
  );
}

type LiveMessages = ReturnType<typeof useMessages>["app"]["chat"]["live"];

function failureText(f: TurnFailure | null, live: LiveMessages) {
  if (!f) return live.noAnswer;
  if (f.code === "PROVIDER_ERROR") return live.providerErrors[f.providerError ?? "GENERIC"];
  if (f.code === "TURN_EXPIRED") return live.expired;
  if (f.code === "STREAM_INTERRUPTED") return live.connectionLost;
  return f.message || live.noAnswer;
}

function versionOf(all: MessageDto[], msg: MessageDto) {
  const sibs = siblingsOf(all, msg);
  return { index: Math.max(0, sibs.findIndex((s) => s.id === msg.id)), count: sibs.length };
}

function UserBubble({ text, appear = true }: { text: string; appear?: boolean }) {
  return (
    <motion.div variants={riseItem} initial={appear ? "hidden" : false} animate="show" className="flex w-full justify-end">
      <p className="max-w-[85%] rounded-[22px] bg-surface-muted px-[18px] py-[11px] text-[15px] leading-[22px] whitespace-pre-wrap text-foreground">
        {text}
      </p>
    </motion.div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">{children}</div>;
}
