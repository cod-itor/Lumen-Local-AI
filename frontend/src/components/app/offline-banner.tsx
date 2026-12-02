"use client";

import { WifiOff, Wifi } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMessages } from "@/i18n/provider";
import { cn } from "@/lib/utils";

const DEMO = process.env.NEXT_PUBLIC_LUMEN_DEMO === "1";

function subscribe(l: () => void) {
  window.addEventListener("online", l);
  window.addEventListener("offline", l);
  return () => {
    window.removeEventListener("online", l);
    window.removeEventListener("offline", l);
  };
}

/** Lumen on this computer keeps working offline (its server is localhost); only the web is gone. */
const isLocal = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);

/**
 * A banner while the browser is offline, and a short "back online" line after. No service worker: nothing is cached,
 * this only says what will not work. Announced politely to screen readers; no animation.
 */
export function OfflineBanner() {
  const t = useMessages().app.offline;
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  const [back, setBack] = useState(false);
  const wasOffline = useRef(false);

  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    const show = window.setTimeout(() => setBack(true), 0);
    const hide = window.setTimeout(() => setBack(false), 3000);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [online]);

  const text = !online ? (DEMO ? t.demo : isLocal() ? t.local : t.remote) : back ? t.back : null;
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-2 z-[60] flex justify-center px-4">
      {text && (
        <p
          className={cn(
            "pointer-events-auto flex max-w-[640px] items-start gap-2 rounded-2xl border px-3.5 py-2 text-[13px] leading-[18px] shadow-lg",
            online
              ? "border-border bg-popover text-foreground"
              : "border-brand-orange-strong/40 bg-popover text-foreground",
          )}
        >
          {online ? (
            <Wifi className="mt-px size-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <WifiOff className="mt-px size-4 shrink-0 text-brand-orange-strong" aria-hidden />
          )}
          <span>{text}</span>
        </p>
      )}
    </div>
  );
}
