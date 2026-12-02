"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useMessages } from "@/i18n/provider";
import { bindEditor, changed, setNotice, unbindEditor } from "@/lib/pages/store";
import type { PageEditorHandle } from "@/lib/pages/types";

/**
 * The page's editing area. The editor library is loaded on demand (`await import`), so it is never in a chunk another
 * route loads; a fixed skeleton holds its place meanwhile. One editor per page id: the old one is destroyed before a
 * new one mounts (the component is keyed by page id).
 */
export function PageEditor({
  pageId,
  title,
  readOnly,
  maxBytes,
  onReady,
}: {
  pageId: string;
  title: string;
  readOnly: boolean;
  maxBytes: number;
  onReady: (h: PageEditorHandle | null) => void;
}) {
  const m = useMessages().pages;
  const locale = useLocale();
  const host = useRef<HTMLDivElement>(null);
  const handleRef = useRef<PageEditorHandle | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  // Latest values for the one-time mount below.
  const init = useRef({ title, readOnly, maxBytes, onReady, label: m.header.titleLabel, placeholder: m.toolbar.emptyHintPlain });
  useEffect(() => {
    init.current = { title, readOnly, maxBytes, onReady, label: m.header.titleLabel, placeholder: m.toolbar.emptyHintPlain };
  });

  useEffect(() => {
    let cancelled = false;
    let handle: PageEditorHandle | null = null;
    let off: (() => void) | null = null;
    const el = host.current;
    if (!el) return;
    (async () => {
      try {
        const mod = await import("@/lib/pages/editor");
        if (cancelled) return;
        const i = init.current;
        handle = await mod.createPageEditor(el, {
          markdown: "",
          label: i.title || i.label,
          locale,
          placeholder: i.placeholder,
          maxBytes: i.maxBytes,
          readOnly: true,
          // The latest paste decides which notice shows: a paste that fits replaces an earlier "too much".
          onPasteLimit: (kind) => {
            setNotice(pageId, "pasteRefused", kind === "refused");
            if (kind === "near") setNotice(pageId, "nearLimit", true);
          },
        });
        if (cancelled) return handle.destroy();
        // Opening a page makes no transaction, no dirty flag and no save: the text goes in through setMarkdown.
        const bound = bindEditor(pageId, handle);
        handle.setMarkdown(bound.content);
        handle.setReadOnly(bound.readOnly || init.current.readOnly);
        off = handle.onChange(() => changed(pageId));
        handleRef.current = handle;
        setState("ready");
        init.current.onReady(handle);
      } catch {
        if (!cancelled) setState("failed");
      }
    })();
    return () => {
      cancelled = true;
      off?.();
      if (handle) {
        unbindEditor(pageId, handle);
        handle.destroy();
      }
      handleRef.current = null;
      init.current.onReady(null);
    };
    // One editor per page id (the component is keyed by it); locale only matters for its first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);

  useEffect(() => {
    handleRef.current?.setReadOnly(readOnly);
  }, [readOnly, state]);

  return (
    <div className="relative">
      {state === "loading" && (
        <div aria-hidden className="flex flex-col gap-3 pt-1">
          <span className="h-3.5 w-[92%] animate-pulse rounded-full bg-foreground/8" />
          <span className="h-3.5 w-[84%] animate-pulse rounded-full bg-foreground/8" />
          <span className="h-3.5 w-[66%] animate-pulse rounded-full bg-foreground/8" />
        </div>
      )}
      {state === "failed" && (
        <p role="alert" className="text-[14px] text-destructive">
          {m.errors.loadFailed}
        </p>
      )}
      <div ref={host} className="lumen-page" data-page-editor hidden={state !== "ready"} />
    </div>
  );
}
