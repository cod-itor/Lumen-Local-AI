"use client";

import { openSettings } from "@/lib/settings-modal";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowDown, ChevronLeft, ChevronRight, Pencil } from "lucide-react";
import { cn } from "@/lib/utils";
import { Icon } from "@/components/icon";
import { format } from "@/i18n/messages";
import { useCopy } from "./assistant-answer";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "@/components/app/composer";
import { useAttachToDocuments } from "./attach-to-documents";
import { ModelNotice, modelNoticeText, setupErrorText } from "@/components/app/setup-notice";
import { useMessages, useTranslate } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { usableProviders, useChatModel } from "@/lib/chat-model";
import { activePath, deepestLeaf, siblingsOf } from "@/lib/chat-tree";
import { takePendingPrompt } from "@/lib/harness/pending";
import { useHarnessTurn, type TurnFailure } from "@/lib/harness/useHarnessTurn";
import { useSession } from "@/lib/session";
import { featureState, useStatus } from "@/lib/status";
import { loadRules, openRulesPanel, useRules, WEB_SEARCH_RULE } from "@/lib/rules";
import { followUpsFor } from "@/lib/followups";
import { joinContinuations } from "@/lib/continuation";
import { useJumpToMessage } from "@/lib/message-search";
import { codeText } from "@/lib/error-text";
import { modelAnswered, useJustSwitched } from "@/lib/model-switch";
import { nameOf } from "@/components/app/model-picker";
import type { AppMessages } from "@/i18n/messages/en/app";
import type { ChatDto, ChatMessagesResponse, HarnessTurnRequest, MessageDto, ProviderDto, SourceDto } from "@/types/api";
import { riseItem } from "./assistant-answer";
import { LiveAssistantMessage } from "./live-message";
import { isPageMessage, PageCard, PageModeChip } from "./page-card";
import { withPageMode } from "@/lib/pages/chat-mode";
import { isPageReply, PageReply, PageRefNote } from "./change-card";
import { SearchApproval } from "./search-approval";
import { LiveReply } from "./web-search-view";
import { ShellRightPanel } from "@/components/app/right-panel";
import { DockedPage } from "@/components/pages/docked-page";
import { usePageLink } from "@/lib/pages/chat-link";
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
  // Pages: an answer that opens a page docks it here and starts the writing (Chat tab only).
  usePageLink(data?.messages ?? null, sideSources);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoverSource, setHoverSource] = useState<number | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const sourcesId = `chat-sources-${chatId}`;
  const [failure, setFailure] = useState<TurnFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [restore, setRestore] = useState<{ text: string; key: number } | null>(null);
  // Edit a sent message (a new sibling, API editOf): which bubble shows the editor, with the text to start from.
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  // While an edit is being sent, the edited message and everything below it are hidden (the pending bubble takes
  // their place). A message id, not a leaf: editing the first message hides the whole path.
  const [hideFrom, setHideFrom] = useState<string | null>(null);
  const rules = useRules();
  useEffect(() => {
    void loadRules();
  }, []);
  const { ui, start, stop, respond, busy } = useHarnessTurn();
  // The model writing the current turn, and whether it was just picked in the header (it may still be loading).
  const [turnModel, setTurnModel] = useState<ProviderDto | null>(null);
  const justSwitched = useJustSwitched();
  useEffect(() => {
    if (ui.text && turnModel) modelAnswered(turnModel.id);
  }, [ui.text, turnModel]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();
  // Follow the answer: true while the reader is at (or near) the bottom. Only scrolling up clears it, so a smooth
  // scroll on its way down or text growing below never stops the follow.
  const atBottom = useRef(true);
  const busyRef = useRef(false);
  const [showJump, setShowJump] = useState(false);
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

  const scrollDown = () => {
    atBottom.current = true;
    setShowJump(false);
    requestAnimationFrame(() =>
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" }),
    );
  };

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  // One passive scroll listener and one ResizeObserver on the content: while an answer is written the page follows it
  // (instant scroll, only when the reader is at the bottom); otherwise "Jump to latest" shows when there is more below.
  useEffect(() => {
    const root = scrollRef.current;
    const content = contentRef.current;
    if (!root || !content) return;
    const distance = () => root.scrollHeight - root.scrollTop - root.clientHeight;
    let lastTop = root.scrollTop;
    const onScroll = () => {
      const d = distance();
      if (d < 120) atBottom.current = true;
      else if (root.scrollTop < lastTop - 1) atBottom.current = false;
      lastTop = root.scrollTop;
      setShowJump(!atBottom.current && d >= 120);
    };
    const ro = new ResizeObserver(() => {
      if (busyRef.current && atBottom.current) {
        root.scrollTo({ top: root.scrollHeight, behavior: "instant" });
        lastTop = root.scrollTop;
      }
      setShowJump(!atBottom.current && distance() >= 120);
    });
    root.addEventListener("scroll", onScroll, { passive: true });
    ro.observe(content);
    return () => {
      root.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, []);

  const add = (msg: MessageDto) => {
    setData((d) => (d ? { messages: [...d.messages.filter((x) => x.id !== msg.id), msg], leaf: msg.id } : d));
    scrollDown();
  };

  const run = useCallback(
    async (
      req: Omit<HarnessTurnRequest, "task" | "providerId" | "chatId">,
      userText: string | null,
      /** Answer again with another model: this turn only; the default model stays as it is. */
      via?: ProviderDto,
    ) => {
      const turnProvider = via ?? provider;
      if (!turnProvider) return; // the model notice above the composer says why and what to do
      setTurnModel(turnProvider);
      setFailure(null);
      setNotice(null);
      setPendingUser(userText);
      setEditing(null);
      if (req.editOf) setHideFrom(req.editOf);
      let saved = false;
      scrollDown();
      if (sideSources) req = await withPageMode(req);
      await start(
        { task: "MESSAGE", providerId: turnProvider.id, chatId, ...req },
        {
          onUserMessage: (u) => {
            saved = true;
            keepInPlace(u.id);
            setPendingUser(null);
            setHideFrom(null);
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
            // An edit goes back to its own editor instead (below).
            if (!f.userMessageId && userText && !req.editOf) setRestore({ text: userText, key: Date.now() });
            if (f.code === "FEATURE_UNAVAILABLE") void status.refresh();
          },
          onCancelled: () => {
            setPendingUser(null);
            setNotice(live.cancelled);
          },
        },
        turnProvider,
      );
      setPendingUser(null);
      setHideFrom(null);
      // An edit that was not saved (refused, cancelled): the old branch shows again and the edited text stays open.
      if (req.editOf && !saved && userText) setEditing({ id: req.editOf, text: userText });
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
  const otherModels = useMemo(
    () => usableProviders(session.providers, status.features?.hostChat ?? false, { documents: !!onCite }),
    [session.providers, status.features?.hostChat, onCite],
  );
  // An edited message may search like one typed in this composer (the Rules panel switch applies on the server).
  const editWebSearch = composer?.searchWeb !== false && featureState(status, "webSearch") === "ready" && providerWeb;
  /**
   * TURN_ON / VERIFY_WITH_WEB_SEARCH: web search is switched in the Rules panel only, so "Check with web search" shows
   * only while that rule is off and opens the panel; it never turns anything on by itself.
   */
  const webRuleOff =
    composer?.searchWeb !== false &&
    featureState(status, "webSearch") === "ready" &&
    providerWeb &&
    rules.disabled.includes("quality.web_search");

  const fullPath = useMemo(() => (data ? activePath(data.messages, data.leaf) : []), [data]);
  const path = useMemo(() => {
    const cut = hideFrom ? fullPath.findIndex((x) => x.id === hideFrom) : -1;
    return cut >= 0 ? fullPath.slice(0, cut) : fullPath;
  }, [fullPath, hideFrom]);
  const last = path[path.length - 1];
  // "Continue" answers are drawn joined to the cut-off answer they finish (the data stays two messages).
  const joins = useMemo(() => joinContinuations(path), [path]);
  // Opened from a message hit in the sidebar search (?m=<id>): scroll to it once the thread is on screen.
  useJumpToMessage(path, data !== null);
  const unanswered = last?.role === "USER" ? last : null;
  // "Which part?" chips: the same message again, with that section as the cursor's section (last answer only).
  const pickSectionFor = (msg: MessageDto) => {
    const asked = data?.messages.find((x) => x.id === msg.parentId)?.content;
    const pageId = msg.meta.page?.pageId;
    if (msg.id !== last?.id || !provider || busy || !asked || !pageId) return undefined;
    return (k: number) => void run({ content: asked, page: { mode: "EDIT", pageId, hasSelection: false, cursorSection: k, section: k } }, asked);
  };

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
    accessed: msg.createdAt,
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

  // Just picked in the header and no word yet: the model may be loading (many seconds for a large one). The prepare
  // stages (checking, searching…) still show; only the wait for the first word is named.
  const loadingSwitched =
    busy &&
    !ui.text &&
    !!turnModel &&
    justSwitched === turnModel.id &&
    (ui.stage === null || ui.stage === "QUEUED" || ui.stage === "GENERATING" || ui.stage === "BUILDING_PROMPT");
  const stageLabel =
    ui.phase === "loadingModel"
      ? t("app.chat.live.loadingModel", { pct: String(Math.round((ui.modelProgress?.p ?? 0) * 100)) })
      : loadingSwitched && turnModel
      ? t("app.chat.live.loadingNamed", { model: nameOf(turnModel) })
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
          ref={contentRef}
          initial="hidden"
          animate="show"
          variants={{ show: { transition: { staggerChildren: 0.05 } } }}
          className="mx-auto flex w-[min(var(--chat-width),calc(100%-108px))] flex-col gap-7 pt-3 pb-8 max-sm:w-[calc(100%-32px)]"
        >
          {header}
          {path.filter((msg) => !joins.hidden.has(msg.id)).map((msg) =>
            msg.role === "USER" ? (
              <Fragment key={msg.id}>
                <UserBubble
                  text={msg.content}
                  appear={!inPlace.has(msg.id)}
                  busy={busy}
                  editText={editing?.id === msg.id ? editing.text : null}
                  onEdit={() => setEditing({ id: msg.id, text: msg.content })}
                  onCancelEdit={() => setEditing(null)}
                  onSaveEdit={(text) => void run({ content: text, editOf: msg.id, webSearch: editWebSearch }, text)}
                  version={versionOf(data?.messages ?? [], msg)}
                  onVersion={(d) => void switchVersion(msg, d)}
                />
              </Fragment>
            ) : (
              <div key={msg.id} data-answer-id={msg.id} className="w-full">
              {isPageMessage(msg) ? (
                <PageCard
                  message={msg}
                  chatId={chatId}
                  busy={busy}
                  onAnswerInChat={msg.id === last?.id && provider ? () => void run({ regenerateOf: msg.id, page: { mode: "NEVER" } }, null) : undefined}
                />
              ) : isPageReply(msg) ? (
                <PageReply message={msg} onPickSection={pickSectionFor(msg)} />
              ) : (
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
                models={provider ? { list: otherModels, onPick: (p) => void run({ regenerateOf: msg.id }, null, p) } : undefined}
                askedIn={data?.messages.find((x) => x.id === msg.parentId)?.meta.inputLanguage ?? null}
                continued={joins.earlierOf.get(msg.id)}
                onWebSearch={webRuleOff ? (e) => openRulesPanel(WEB_SEARCH_RULE, e.currentTarget) : undefined}
                followUps={
                  msg.id === last?.id && provider
                    ? {
                        items: followUpsFor(msg, { translation: featureState(status, "translation") === "ready" }),
                        onSend: (phrase) => void run({ content: phrase, webSearch: editWebSearch }, phrase),
                      }
                    : undefined
                }
              />
              )}
              <PageRefNote message={msg} />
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
                  failureText(failure, live, m.app)}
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

      <div className="relative mx-auto w-[min(calc(var(--chat-width)+20px),calc(100%-88px))] shrink-0 pt-3 max-sm:w-[calc(100%-16px)]">
        <AnimatePresence>
          {showJump && (
            <motion.button
              key="jump"
              type="button"
              aria-label={live.jumpToLatest}
              title={live.jumpToLatest}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.16 }}
              onClick={scrollDown}
              className="glass absolute bottom-full left-1/2 z-10 mb-1 -ml-[18px] flex size-9 items-center justify-center rounded-full text-foreground hover:bg-accent focus-visible:shadow-[0_0_0_3px_var(--brand-blue-soft)] focus-visible:outline-none"
            >
              <ArrowDown size={17} aria-hidden />
            </motion.button>
          )}
        </AnimatePresence>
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
          draftKey={chatId}
          onStop={() => void stop()}
          onSubmit={(text, o) => void run({ content: text, webSearch: o.webSearch && providerWeb }, text)}
          leading={sideSources ? <PageModeChip /> : undefined}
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
      {sideSources && <DockedPage chatId={chatId} />}
    </div>
  );
}

type LiveMessages = ReturnType<typeof useMessages>["app"]["chat"]["live"];

function failureText(f: TurnFailure | null, live: LiveMessages, app: AppMessages) {
  if (!f) return live.noAnswer;
  if (f.code === "PROVIDER_ERROR") return live.providerErrors[f.providerError ?? "GENERIC"];
  if (f.code === "TURN_EXPIRED") return live.expired;
  if (f.code === "STREAM_INTERRUPTED") return live.connectionLost;
  // Plain words for the code, never the server's English message (a guard refusal keeps its own text).
  if (f.code === "GUARD_BLOCKED" && f.message) return f.message;
  return f.code ? codeText(app, f.code) : live.noAnswer;
}

function versionOf(all: MessageDto[], msg: MessageDto) {
  const sibs = siblingsOf(all, msg);
  return { index: Math.max(0, sibs.findIndex((s) => s.id === msg.id)), count: sibs.length };
}

const actionBtn =
  "flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
const EDIT_MAX = 4000;

/**
 * A sent message. Copy and Edit show on hover and on keyboard focus (always on touch screens); "< 1 / 2 >" when the
 * message has other versions. Edit opens an inline editor: Enter saves, Shift+Enter is a new line, Esc cancels.
 * The pending bubble (no `onEdit`) has no actions.
 */
function UserBubble({
  text,
  appear = true,
  busy = false,
  editText = null,
  onEdit,
  onCancelEdit,
  onSaveEdit,
  version,
  onVersion,
}: {
  text: string;
  appear?: boolean;
  busy?: boolean;
  /** Not null: the editor is open, starting from this text. */
  editText?: string | null;
  onEdit?: () => void;
  onCancelEdit?: () => void;
  onSaveEdit?: (text: string) => void;
  version?: { index: number; count: number };
  onVersion?: (delta: -1 | 1) => void;
}) {
  const m = useMessages();
  const a = m.app.chat.actions;
  const [copied, copy] = useCopy();
  const editBtn = useRef<HTMLButtonElement>(null);
  const editingNow = editText !== null;
  // Closing the editor puts focus back on Edit (keyboard users keep their place).
  const wasEditing = useRef(editingNow);
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (wasEditing.current && !editingNow && lost) editBtn.current?.focus({ preventScroll: true });
    wasEditing.current = editingNow;
  }, [editingNow]);

  if (editingNow && onSaveEdit && onCancelEdit) {
    return <EditBox initial={editText} busy={busy} onSave={onSaveEdit} onCancel={onCancelEdit} />;
  }
  return (
    <motion.div
      variants={riseItem}
      initial={appear ? "hidden" : false}
      animate="show"
      className="group flex w-full flex-col items-end gap-1"
    >
      <p className="max-w-[85%] rounded-[22px] bg-surface-muted px-[18px] py-[11px] text-[15px] leading-[22px] whitespace-pre-wrap text-foreground">
        {text}
      </p>
      {onEdit && (
        <div
          className={cn(
            "flex items-center gap-[2px] transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100",
            version && version.count > 1 ? "opacity-100" : "opacity-0",
          )}
        >
          {version && onVersion && version.count > 1 && (
            <div className="mr-1 flex items-center text-[12px] text-muted-foreground tabular-nums">
              <button
                type="button"
                className={actionBtn}
                disabled={busy || version.index === 0}
                onClick={() => onVersion(-1)}
                aria-label={a.previousVersion}
              >
                <ChevronLeft size={15} />
              </button>
              <span aria-label={format(a.versionOf, { n: version.index + 1, total: version.count })}>
                {version.index + 1} / {version.count}
              </span>
              <button
                type="button"
                className={actionBtn}
                disabled={busy || version.index === version.count - 1}
                onClick={() => onVersion(1)}
                aria-label={a.nextVersion}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => copy(text)}
            aria-label={copied ? m.common.copied : a.copyMessage}
            title={copied ? m.common.copied : a.copyMessage}
            className={actionBtn}
          >
            <Icon name={copied ? "chat-check" : "chat-copy"} size={copied ? 12 : 15} />
          </button>
          <button
            ref={editBtn}
            type="button"
            onClick={onEdit}
            disabled={busy}
            aria-label={a.editMessage}
            title={a.editMessage}
            className={actionBtn}
          >
            <Pencil size={14} />
          </button>
        </div>
      )}
    </motion.div>
  );
}

function EditBox({
  initial,
  busy,
  onSave,
  onCancel,
}: {
  initial: string;
  busy: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const a = useMessages().app.chat.actions;
  const [value, setValue] = useState(initial.slice(0, EDIT_MAX));
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const canSave = !busy && value.trim().length > 0;
  const save = () => {
    if (canSave) onSave(value.trim());
  };
  return (
    <form
      className="ml-auto flex w-full max-w-[85%] flex-col gap-2 rounded-[22px] bg-surface-muted px-[18px] py-[11px] focus-within:shadow-[0_0_0_3px_var(--brand-blue-soft)]"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <textarea
        ref={ref}
        value={value}
        maxLength={EDIT_MAX}
        aria-label={a.editLabel}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        className="field-sizing-content max-h-60 min-h-[44px] w-full resize-none bg-transparent text-[15px] leading-[22px] text-foreground outline-none"
      />
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full px-3 py-[6px] text-[12.5px] font-medium text-foreground hover:bg-accent"
        >
          {a.cancelEdit}
        </button>
        <button
          type="submit"
          aria-disabled={!canSave || undefined}
          className="bg-primary-fill rounded-full px-3 py-[6px] text-[12.5px] font-medium aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
        >
          {a.saveEdit}
        </button>
      </div>
    </form>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">{children}</div>;
}
