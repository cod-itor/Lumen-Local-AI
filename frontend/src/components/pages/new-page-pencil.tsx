"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useMessages } from "@/i18n/provider";
import { api } from "@/lib/api";
import { addPageRow } from "@/lib/pages/list-store";
import type { PageDto } from "@/types/api";

/** The sidebar pencil on /pages: a new blank page (a refusal, e.g. the page limit, shows on the list). */
export function NewPagePencil({ className, children }: { className: string; children: ReactNode }) {
  const m = useMessages().pages.nav;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      aria-label={m.newPage}
      disabled={busy}
      className={className}
      onClick={async () => {
        setBusy(true);
        try {
          const page = await api.post<PageDto>("/api/pages", {});
          addPageRow(page);
          router.push(`/pages/${page.id}`);
        } catch {
          router.push("/pages");
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
    </button>
  );
}
