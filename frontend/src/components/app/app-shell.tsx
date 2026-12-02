"use client";

import { SettingsModal } from "@/components/settings/settings-modal";
import { RulesPanel } from "@/components/rules/rules-panel";
import { motion } from "motion/react";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";
import { useChatModel } from "@/lib/chat-model";
import { DocumentsProvider, useDocuments } from "@/lib/documents";
import { ImagesProvider } from "@/lib/images";
import { featureState, StatusProvider, stoppedProgram, useStatus, type FeatureKey } from "@/lib/status";
import { initialsOf, modelLabel, SessionProvider, useSession } from "@/lib/session";
import type { AppSection, ChatSummary, ModelStatus, User } from "@/types";
import { ChatWidthDialog } from "./chat-width-dialog";
import { AppGlows } from "./glows";
import { sectionOf, ShellProvider, useShell } from "./shell-context";
import { SidebarFrame } from "./sidebar";
import { Shortcuts } from "./shortcuts";
import { OfflineBanner } from "./offline-banner";
import { ChatSidebarBody } from "./sidebar-chat";
import { TopBar } from "./top-bar";
import { DUR, EASE } from "@/lib/motion";

export type ShellData = {
  user: User;
  chatHistory: ChatSummary[];
  /** Section-specific sidebar bodies rendered on the server (documents, image). */
  sidebars: Partial<Record<AppSection, React.ReactNode>>;
  /** Default landing page for each tab before the user has visited it. */
  tabHomes: { chat: string; documents: string; image: string };
};

export function AppShell({ data, children }: { data: ShellData; children: React.ReactNode }) {
  return (
    <SessionProvider>
      <StatusProvider>
      <ProviderSync />
      <DocumentsProvider>
        <ImagesProvider>
          <ShellProvider>
            <ShellLayout data={data}>{children}</ShellLayout>
            {/* Settings is a dialog over the app, never a page: opening it keeps everything behind mounted. */}
            <SettingsModal />
            {/* The one rules panel: opened from the composer shield, Settings → Privacy and an answer's "Rules off" mark. */}
            <RulesPanel />
            <Shortcuts />
            <OfflineBanner />
          </ShellProvider>
        </ImagesProvider>
      </DocumentsProvider>
      </StatusProvider>
    </SessionProvider>
  );
}

/**
 * Re-reads the provider list when host chat turns on or off (e.g. after ./start.sh and "Try again"): the backend
 * fixes the built-in model's row, and its default, on the next list read.
 */
function ProviderSync() {
  const hostChat = useStatus().features?.hostChat;
  const { reloadProviders } = useSession();
  const seen = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (hostChat === undefined) return;
    if (seen.current !== undefined && seen.current !== hostChat) void reloadProviders();
    seen.current = hostChat;
  }, [hostChat, reloadProviders]);
  return null;
}

/**
 * Layout: [sidebar] [header (full width, stable) / content + right panel].
 * The header spans the whole area right of the sidebar, so the tab bar stays
 * in the same place on every page; side panels open underneath it.
 */
function ShellLayout({ data, children }: { data: ShellData; children: React.ReactNode }) {
  const pathname = usePathname();
  const section = sectionOf(pathname);
  const { setRightPanelHost, chatWidthOpen, setChatWidthOpen } = useShell();
  const session = useSession();
  const status = useStatus();
  const model = useChatModel();
  const docs = useDocuments();
  const sd = useMessages().app.sidebar.statusDetail;

  const user: User = session.me
    ? { id: session.me.user.id, name: session.me.user.name, initials: initialsOf(session.me.user.name), plan: session.me.user.email }
    : { ...data.user, name: "", initials: "", plan: "" };
  const liveModel = modelLabel(session.provider);
  const downDetail = status.down === "server" ? sd.serverDown : sd.aiDown;

  // Every card shows live data only: the model in use (chat, learn) or the host feature (documents, image).
  const chatStatus: ModelStatus =
    model.kind === "loading"
      ? { name: liveModel ?? "…", state: "loading", detail: "" }
      : model.kind === "down"
        ? { name: liveModel ?? "—", state: "unavailable", detail: downDetail }
        : model.kind === "none"
          ? { name: "—", state: "idle", detail: sd.none }
          : model.kind === "hostMissing"
            ? {
                name: liveModel ?? "—",
                state: "unavailable",
                detail: model.reason === "notRunning" ? sd.ollamaDown : sd.hostNotInstalled,
              }
            : { name: liveModel ?? "—", state: "ready", detail: sd.local };
  const featureCard = (name: string, key: FeatureKey, readyDetail: string): ModelStatus => {
    const state = featureState(status, key);
    if (state === "ready") return { name, state: "ready", detail: readyDetail };
    if (state === "loading") return { name, state: "loading", detail: "" };
    const stopped = stoppedProgram(status, key) === "ollama" ? sd.ollamaDown : sd.searchDown;
    const detail = state === "down" ? downDetail : state === "notRunning" ? stopped : sd.notInstalled;
    return { name, state: "unavailable", detail };
  };
  const indexing = docs.documents.filter((d) => d.status === "UPLOADED" || d.status === "PARSING" || d.status === "EMBEDDING").length;
  const statusFor: Record<AppSection, ModelStatus> = {
    chat: chatStatus,
    learn: chatStatus,
    pages: chatStatus,
    documents: featureCard(
      sd.documents,
      "documents",
      indexing > 0 ? format(sd.indexing, { count: indexing }) : sd.documentsReady,
    ),
    image: featureCard(sd.images, "images", sd.imagesReady),
  };

  const sidebarKey = section === "learn" || section === "pages" ? "chat" : section;
  const body = (
    <motion.div
      key={sidebarKey}
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: DUR.base, ease: EASE }}
      className="flex flex-col gap-[2px]"
    >
      {data.sidebars[section] ?? <ChatSidebarBody />}
    </motion.div>
  );

  return (
    <div className="bg-window relative flex h-dvh w-full overflow-hidden p-2 sm:p-4">
      <AppGlows />
      <SidebarFrame body={body} status={statusFor[section]} user={user} />
      <div className="relative flex min-w-0 flex-1 flex-col">
        <TopBar section={section} tabHomes={data.tabHomes} />
        <div className="relative flex min-h-0 flex-1">
          <main className="relative min-w-0 flex-1">{children}</main>
          <div ref={setRightPanelHost} className="relative flex h-full shrink-0" />
        </div>
      </div>
      <ChatWidthDialog open={chatWidthOpen} onOpenChange={setChatWidthOpen} />
    </div>
  );
}
