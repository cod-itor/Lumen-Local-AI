"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { SidebarNavItem, SidebarSection } from "@/components/app/sidebar";
import { useMessages } from "@/i18n/provider";
import { chatFor, docsChatTitle, useDocuments } from "@/lib/documents";
import { cn } from "@/lib/utils";
import { NewDocsChatDialog } from "./new-docs-chat";

const SPRING = { type: "spring", stiffness: 500, damping: 40 } as const;

/** Body of Figma "Left Sidebar · Documents" (2:9255) with the live library and DOCS chats. */
export function DocumentsSidebarList() {
  return (
    <Suspense fallback={null}>
      <List />
    </Suspense>
  );
}

function List() {
  const pathname = usePathname();
  const params = useSearchParams();
  const chatParam = params.get("chat");
  const draft = params.get("files") !== null;
  const currentId = pathname.startsWith("/documents/") ? pathname.split("/")[2] : null;
  const msgs = useMessages();
  const m = msgs.app.sidebar;
  const docs = useDocuments();
  const [picking, setPicking] = useState(false);
  const activeChat = chatParam ?? (currentId && !draft ? chatFor(docs.chats, currentId)?.id : null);

  return (
    <>
      {/* Owner: "the new chat should be on the sidebar" — a chat with the files you tick (same as the Chat tab). */}
      <SidebarNavItem icon="nav-plus" label={msgs.app.documents.newChat.button} onClick={() => setPicking(true)} />
      <NewDocsChatDialog open={picking} onOpenChange={setPicking} />
      <SidebarNavItem icon="doc-upload" label={m.newDocumentChat} onClick={docs.pick} />
      <SidebarNavItem
        href="/documents"
        icon="doc-book"
        label={m.materials}
        active={pathname === "/documents"}
      />

      {/* The files themselves are listed once, on the Materials page (owner: no duplicate items in the sidebar). */}
      {docs.chats.length > 0 && (
        <SidebarSection title={m.recents}>
          {docs.chats.map((c) => {
            const active = c.id === activeChat;
            const href = c.documentIds[0] ? `/documents/${c.documentIds[0]}?chat=${c.id}` : "/documents";
            return (
              <Link
                key={c.id}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex h-[34px] w-full shrink-0 items-center rounded-[10px] px-[10px] transition-colors",
                  !active && "hover:bg-accent/60",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="doc-recent-active"
                    transition={SPRING}
                    className="absolute inset-0 rounded-[10px] bg-nav-active shadow-soft"
                  />
                )}
                <span className="relative min-w-0 flex-1 truncate text-[13.5px] text-foreground-secondary">{docsChatTitle(c, docs.documents, msgs.app.documents.chatFiles.more)}</span>
              </Link>
            );
          })}
        </SidebarSection>
      )}
    </>
  );
}
