"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ShellRightPanel } from "@/components/app/right-panel";
import { useMessages } from "@/i18n/provider";
import { closeDockedPage, useDockedPageId, useIsWide } from "@/lib/pages/dock";
import { PageSurface } from "./page-surface";

/** Chat keeps at least 380 px; the page is at most 1100 px (FRONTEND.md §12.2). */
const maxWidth = () => {
  const sidebar = document.querySelector<HTMLElement>("[data-app-sidebar]")?.getBoundingClientRect().width ?? 300;
  return Math.max(420, Math.min(1100, window.innerWidth - sidebar - 380));
};

/**
 * The page docked in the right-panel slot of a chat (`?page=`). Never a bottom sheet: below 1200 px the URL is
 * replaced with the full route `/pages/{id}?from={chatId}`.
 */
export function DockedPage({ chatId }: { chatId: string }) {
  const m = useMessages().pages;
  const pageId = useDockedPageId();
  const wide = useIsWide();
  const router = useRouter();

  useEffect(() => {
    if (pageId && !wide) router.replace(`/pages/${pageId}?from=${chatId}`);
  }, [pageId, wide, chatId, router]);

  return (
    <ShellRightPanel
      open={!!pageId && wide}
      width={560}
      min={420}
      max={maxWidth}
      sheet={false}
      closeOnEscape={false}
      panelId="page"
      label={m.nav.page}
      onClose={closeDockedPage}
    >
      {pageId && (
        <PageSurface key={pageId} pageId={pageId} fromChat={chatId} docked={{ onClose: closeDockedPage, fullHref: `/pages/${pageId}?from=${chatId}` }} />
      )}
    </ShellRightPanel>
  );
}
