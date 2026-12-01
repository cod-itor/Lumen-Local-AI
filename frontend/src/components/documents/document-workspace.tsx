"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Composer } from "@/components/app/composer";
import { ShellRightPanel } from "@/components/app/right-panel";
import { FeatureNotice, ModelNotice, modelNoticeText, setupErrorOf } from "@/components/app/setup-notice";
import { LiveChatThread } from "@/components/chat/live-chat-thread";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { api, ApiError } from "@/lib/api";
import { useChatModel } from "@/lib/chat-model";
import { chatFor, fileKind, toMaterial, useDocuments } from "@/lib/documents";
import { clearDocsQuestion, peekDocsQuestion } from "@/lib/docs-handoff";
import { setPendingPrompt } from "@/lib/harness/pending";
import { useOptionalStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import type { ChatDto, DocumentDto, SourceDto } from "@/types/api";
import { FileViewer, type ViewerFocus } from "./file-viewer";
import { SourcePicker } from "./source-picker";
import { DUR, EASE } from "@/lib/motion";


/**
 * Figma "05 · Documents · Material open" with live data (FRONTEND.md §7.4): the DOCS chat for this file, the
 * source picker (the chat's documentIds) and the file viewer that opens each citation at its passage.
 */
export function DocumentWorkspace({
  documentId,
  chatParam,
  filesParam = null,
}: {
  documentId: string;
  chatParam: string | null;
  /** A new chat picked on the Documents tab (`?files=a,b`): a draft until its first message creates the chat. */
  filesParam?: string | null;
}) {
  const msgs = useMessages();
  const m = msgs.app.documents;
  const docs = useDocuments();
  const model = useChatModel();
  const status = useOptionalStatus();
  const [restore, setRestore] = useState<{ text: string; key: number } | null>(null);
  const doc = docs.documents.find((d) => d.id === documentId) ?? null;
  const [startedChat, setStartedChat] = useState<string | null>(null);
  const chat =
    (chatParam ? docs.chats.find((c) => c.id === chatParam) : null) ??
    (startedChat ? docs.chats.find((c) => c.id === startedChat) : null) ??
    (filesParam ? null : chatFor(docs.chats, documentId));
  const chatId = chat?.id ?? startedChat;
  const [draft, setDraft] = useState<string[] | null>(null);
  const exists = (id: string) => docs.documents.some((d) => d.id === id);
  const picked = filesParam ? filesParam.split(",").filter(Boolean) : [documentId];
  // A chat's files come from the API (a deleted file is already gone from them); a draft drops deleted files here.
  const sources = chat ? chat.documentIds : (draft ?? picked).filter(exists);
  const [viewerOpen, setViewerOpen] = useState(true);
  const [viewDoc, setViewDoc] = useState(documentId);
  const [focus, setFocus] = useState<ViewerFocus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shownDoc = docs.documents.find((d) => d.id === viewDoc) ?? doc ?? docs.documents.find((d) => sources.includes(d.id)) ?? null;
  const materials = docs.documents.map((d) => toMaterial(d, docs.progress[d.id], docs.failures[d.id]));
  const sourceDocs = sources.map((id) => docs.documents.find((d) => d.id === id)).filter((d) => !!d);
  const ready = sourceDocs.length > 0 && sourceDocs.every((d) => d.status === "READY");
  const pending = sourceDocs.find((d) => d.status !== "READY") ?? null;

  const changeSources = async (wanted: string[]) => {
    const ids = wanted.filter((id) => docs.documents.some((d) => d.id === id && d.status === "READY"));
    if (ids.length === 0) return;
    if (!chat) {
      setDraft(ids);
      return;
    }
    try {
      const updated = await api.patch<ChatDto>(`/api/chats/${chat.id}`, { documentIds: ids });
      docs.touchChat(updated);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : m.library.errors.GENERIC);
    }
  };

  /** Opens the viewer at a cited passage; `passages` (that file's cited passages) lets the viewer step through them. */
  const openSource = (src: SourceDto, passages?: SourceDto[]) => {
    if (!src.documentId) return;
    const list = (passages ?? []).filter((p) => p.documentId === src.documentId).map((p) => ({ chunkId: p.chunkId, page: p.page }));
    const at = (passages ?? []).filter((p) => p.documentId === src.documentId).findIndex((p) => p.n === src.n);
    setViewDoc(src.documentId);
    setViewerOpen(true);
    setFocus((f) => ({
      chunkId: src.chunkId,
      page: src.page,
      nonce: (f?.nonce ?? 0) + 1,
      ...(list.length > 1 ? { passages: list, index: Math.max(0, at) } : {}),
    }));
  };

  const picker = (variant: "pill" | "chip") => (
    <SourcePicker
      materials={materials}
      selected={sources}
      currentId={doc ? documentId : (sources[0] ?? documentId)}
      onChange={(ids) => void changeSources(ids)}
      variant={variant}
    />
  );

  const composer = {
    placeholder: m.placeholder,
    searchWeb: false,
    // One upload control per screen: "Upload material" in the sidebar (owner).
    attach: false,
    leading: picker("chip"),
  };

  // First message: create the DOCS chat with the picked files, then the thread sends the prompt.
  const firstSend = async (text: string) => {
    if (docs.unavailable) return; // the documents notice is already on screen
    if (!ready) {
      setError(m.library.notReady);
      return;
    }
    try {
      const created = await api.post<ChatDto>("/api/chats", { tab: "DOCS", documentIds: sources });
      setPendingPrompt(created.id, text, false);
      docs.touchChat(created);
      setStartedChat(created.id);
      // The address now names the chat (a reload or a shared tab opens it, not the draft); no navigation, no remount.
      window.history.replaceState(null, "", `/documents/${documentId}?chat=${created.id}`);
    } catch (e) {
      // Nothing was saved: give the text back and say why in our own words.
      if (e instanceof ApiError && e.code === "FEATURE_UNAVAILABLE") void status?.refresh();
      setError(setupErrorOf(msgs.app.setup, e, status) ?? m.library.errors.GENERIC);
      setRestore({ text, key: Date.now() });
    }
  };

  // A question typed in the general chat with the files it attached: sent here as the first message once they are
  // ready and a model is set up; otherwise it waits in the box.
  const [handoff] = useState(() => (filesParam ? peekDocsQuestion(filesParam.split(",").filter(Boolean)) : null));
  const handedOff = useRef(false);
  const settledForHandoff = docs.loaded && (!!docs.unavailable || model.kind !== "loading") && (ready || !!docs.unavailable);
  useEffect(() => {
    if (!handoff || chatId || !settledForHandoff) return;
    const t = setTimeout(() => {
      if (handedOff.current) return;
      handedOff.current = true;
      if (filesParam) clearDocsQuestion(filesParam.split(",").filter(Boolean));
      if (model.kind === "ready" && !docs.unavailable) void firstSend(handoff);
      else setRestore({ text: handoff, key: Date.now() });
    }, 0);
    return () => clearTimeout(t);
  });

  if (!docs.loaded) return null;
  // A file deleted after its chat was made: the chat (and its other files) stays usable.
  if (!doc && !chat) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-[14px] text-muted-foreground">{m.library.notFound}</p>
        <Link href="/documents" className="text-[13px] font-medium underline">
          {m.library.title}
        </Link>
      </div>
    );
  }

  const viewer = shownDoc && (
    <ShellRightPanel
      open={viewerOpen}
      width={540}
      label={m.viewer.panel}
      panelId="File viewer"
      className="overflow-hidden"
      onClose={() => setViewerOpen(false)}
    >
      <FileViewer key={shownDoc.id} document={shownDoc} focus={focus} onClose={() => setViewerOpen(false)} />
    </ShellRightPanel>
  );

  // The "not installed" text is already shown as a notice card; don't repeat it here.
  const shownNotice = error ?? (docs.notice !== docs.unavailable ? docs.notice : null);
  const notice = shownNotice && (
    <p role="status" className="text-center text-[12.5px] text-orange-foreground">
      {shownNotice}
    </p>
  );

  // Files deleted after the chat was made (the API drops them from the chat; this session remembers their names).
  const gone = chat ? (docs.deleted[chat.id] ?? []) : [];
  const deletedNote = chat && (chat.documentIds.length === 0 || gone.length > 0 || !doc) && (
    <p role="status" className="max-w-[min(100%,520px)] text-center text-[12.5px] text-orange-foreground">
      {chat.documentIds.length === 0
        ? m.chatFiles.deletedAll
        : gone.length > 0
          ? format(m.chatFiles.deletedSome, { name: gone.join(", ") })
          : m.chatFiles.deletedFile}
    </p>
  );

  if (chatId) {
    return (
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">
          <LiveChatThread
            key={chatId}
            chatId={chatId}
            composer={composer}
            header={
              <div className="flex w-full flex-col items-center gap-2">
                <ChatFiles
                  docs={sourceDocs}
                  viewing={viewerOpen ? (shownDoc?.id ?? null) : null}
                  onOpen={(id) => {
                    setViewDoc(id);
                    setViewerOpen(true);
                  }}
                  picker={picker("pill")}
                />
                {deletedNote}
                <FeatureNotice feature="documents" />
                {notice}
              </div>
            }
            onCite={openSource}
            onChat={docs.touchChat}
          />
        </div>
        {viewer}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col items-center px-[14px]">
      <div className="min-h-0 w-full flex-1 overflow-y-auto [scrollbar-width:none]">
        <div className="mx-auto flex w-full max-w-(--chat-width) flex-col gap-7 pt-3 pb-6">
          <div className="flex justify-center">
            <ChatFiles
              docs={sourceDocs}
              viewing={viewerOpen ? (shownDoc?.id ?? null) : null}
              onOpen={(id) => {
                setViewDoc(id);
                setViewerOpen(true);
              }}
              picker={picker("pill")}
            />
          </div>
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: DUR.base, ease: EASE }}
            className="flex flex-col items-center gap-2 pt-24 text-center"
          >
            <span className="text-[20px] font-semibold tracking-[-0.5px] text-foreground">
              {sourceDocs.length > 1
                ? format(m.chatFiles.askMany, { count: sourceDocs.length })
                : format(m.askAbout, { name: (sourceDocs[0] ?? doc)?.filename ?? "" })}
            </span>
            {/* A skipped feature is never blamed on the file. */}
            {docs.unavailable ? (
              <FeatureNotice feature="documents" className="mt-2" />
            ) : (
              <span className="text-[13px] text-muted-foreground">
                {pending?.status === "FAILED" ? m.library.failedHint : ready ? m.askHint : m.library.notReady}
              </span>
            )}
            {notice}
          </motion.div>
        </div>
      </div>

      <div className="w-full max-w-[calc(var(--chat-width)+20px)] pt-3">
        <ModelNotice model={model} className="mb-3" />
        <Composer
          {...composer}
          canSend={ready && !docs.unavailable && model.kind === "ready"}
          waiting={ready && !docs.unavailable && model.kind === "loading"}
          cannotSendReason={
            docs.unavailable ??
            (!ready ? (pending?.status === "FAILED" ? m.library.failedHint : m.library.notReady) : modelNoticeText(msgs.app.setup, model))
          }
          restore={restore}
          onSubmit={(text) => void firstSend(text)}
        />
      </div>
      <p className="mt-[6px] -mb-[5px] text-center text-[11.5px] leading-[14px] text-subtle">{msgs.common.aiDisclaimer}</p>
      {viewer}
    </div>
  );
}

/**
 * The files this chat answers from, as chips (a long name is cut, the full name is in the tooltip and the label);
 * a chip opens that file in the viewer. The picker pill after them changes the files.
 */
function ChatFiles({
  docs,
  viewing,
  onOpen,
  picker,
}: {
  docs: DocumentDto[];
  viewing: string | null;
  onOpen: (id: string) => void;
  picker: ReactNode;
}) {
  const m = useMessages().app.documents.chatFiles;
  return (
    <div className="flex w-full flex-col items-center gap-1.5">
      {docs.length > 0 && (
        <ul aria-label={m.label} className="flex w-full flex-wrap justify-center gap-1.5">
          {docs.slice(0, MAX_CHIPS).map((d) => {
            const active = d.id === viewing;
            return (
              <li key={d.id} className="min-w-0 max-w-full">
                <button
                  type="button"
                  title={d.filename}
                  aria-label={format(m.open, { name: d.filename })}
                  aria-pressed={active}
                  onClick={() => onOpen(d.id)}
                  className={cn(
                    "flex max-w-[min(170px,100%)] items-center gap-1.5 rounded-full border py-[3px] pr-2.5 pl-1 text-[12px] font-medium transition-colors",
                    active ? "border-foreground/20 bg-accent text-foreground" : "border-border text-foreground-secondary hover:bg-accent",
                  )}
                >
                  <span className={cn("rounded-full px-1.5 py-px text-[9px] font-bold uppercase", TONE[fileKind(d)])}>
                    {fileKind(d)}
                  </span>
                  <span className="min-w-0 truncate">{d.filename}</span>
                </button>
              </li>
            );
          })}
          {docs.length > MAX_CHIPS && (
            <li
              className="flex items-center rounded-full border border-border px-2.5 py-[3px] text-[12px] font-medium text-muted-foreground tabular-nums"
              title={docs.slice(MAX_CHIPS).map((d) => d.filename).join("\n")}
            >
              <span aria-hidden>+{docs.length - MAX_CHIPS}</span>
              <span className="sr-only">{docs.slice(MAX_CHIPS).map((d) => d.filename).join(", ")}</span>
            </li>
          )}
        </ul>
      )}
      {picker}
    </div>
  );
}

/** More files than this: the rest are "+N" (all of them are listed in the picker). */
const MAX_CHIPS = 3;

const TONE = {
  pdf: "bg-danger/14 text-danger",
  docx: "bg-info/14 text-info",
  md: "bg-muted-foreground/14 text-muted-foreground",
  txt: "bg-subtle/14 text-subtle",
} as const;
