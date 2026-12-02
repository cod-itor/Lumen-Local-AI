"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useMessages } from "@/i18n/provider";
import { format } from "@/i18n/messages";
import { cn } from "@/lib/utils";
import { ResizeHandle, useResizableWidth } from "./resize-handle";
import { useShell } from "./shell-context";
import { DUR, EASE } from "@/lib/motion";

/** Panels may take up to ~55% of the window (never more than 900px). */
const panelMax = () =>
  typeof window === "undefined" ? 900 : Math.min(900, Math.round(window.innerWidth * 0.55));


/**
 * Glass panel on the right of the app (Figma: "Right Panel · Sources",
 * "Right Panel · File viewer", "Right Panel · Selected image").
 *
 * Desktop: docked beside the content, under the header, slides open/closed.
 * Mobile/tablet: bottom sheet over the content with a backdrop. On mobile a panel
 * that is open on first render starts closed (calls `onClose`), so pages open to
 * their main content; user actions open it as a sheet.
 */
export function ShellRightPanel({
  open,
  width,
  className,
  children,
  label,
  panelId,
  onClose,
  closeOnEscape = true,
  fit = false,
  min = 280,
  max = panelMax,
  sheet = true,
}: {
  /** Smallest width in px when resizing (default 280). */
  min?: number;
  /** Largest width in px, read on each resize (default: min(900, 55 % of the window)). */
  max?: () => number;
  /** false: never a bottom sheet; below the desktop width the panel is not shown at all (the page panel). */
  sheet?: boolean;
  /** Height follows the content (top-aligned, at most 60% of the window) instead of filling the column. */
  fit?: boolean;
  /** false: Escape does not close it (a panel that stays open while the person works, e.g. the chat's sources). */
  closeOnEscape?: boolean;
  open: boolean;
  /** Default width in px (user can drag the left edge to resize; it's remembered). */
  width: number;
  className?: string;
  children: React.ReactNode;
  /** Accessible name (localized). */
  label: string;
  /** Stable id for the remembered width; defaults to `label` (pass one when the label is translated). */
  panelId?: string;
  /** Closes the panel (backdrop click / Escape / mobile first render). */
  onClose?: () => void;
}) {
  const { rightPanelHost, isDesktop } = useShell();
  const resizeTemplate = useMessages().app.rightPanel.resize;
  const closedInitialMobile = useRef(false);
  // Reduce motion: the panel opens and closes at once (MotionConfig only stops transforms; this is a width change).
  const reduce = useReducedMotion();
  const rs = useResizableWidth({
    storageKey: `lumen:panel-width:${panelId ?? label}`,
    defaultWidth: width,
    min,
    max,
  });

  useEffect(() => {
    if (!sheet) return;
    if (!isDesktop && open && onClose && !closedInitialMobile.current) {
      closedInitialMobile.current = true;
      onClose();
    }
    // only on first mobile render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop]);

  useEffect(() => {
    if (!open || !onClose || !closeOnEscape) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, closeOnEscape]);

  if (!isDesktop) {
    if (!sheet || typeof document === "undefined") return null;
    return createPortal(
      <AnimatePresence>
        {open && (
          <>
            <motion.div
              key="sheet-backdrop"
              aria-hidden
              onClick={onClose}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR.base }}
              className="fixed inset-0 z-40 bg-black/45"
            />
            <motion.aside
              key="sheet"
              aria-label={label}
              role="dialog"
              aria-modal="true"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ duration: DUR.slow, ease: EASE }}
              className={cn(
                // Near-solid: a sheet of text over the chat must not let the text behind show through (phones drop the blur).
                "glass fixed inset-x-2 bottom-2 z-50 flex max-h-[85dvh] flex-col overflow-hidden rounded-[28px] bg-background!",
                className,
              )}
            >
              {children}
            </motion.aside>
          </>
        )}
      </AnimatePresence>,
      document.body,
    );
  }

  if (!rightPanelHost) return null;

  return createPortal(
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="right-panel"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: rs.width + 12, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={rs.dragging || reduce ? { duration: 0 } : { duration: DUR.slow, ease: EASE }}
          className={cn("relative flex h-full shrink-0 justify-end overflow-hidden", fit && "items-start")}
        >
          <ResizeHandle side="left" label={format(resizeTemplate, { panel: label.toLowerCase() })} className="left-0" {...rs} />
          <motion.aside
            aria-label={label}
            initial={{ x: 24 }}
            animate={{ x: 0 }}
            exit={{ x: 24 }}
            transition={{ duration: DUR.slow, ease: EASE }}
            style={{ width: rs.width }}
            className={cn("glass flex flex-col rounded-[28px]", fit ? "max-h-[60dvh] overflow-hidden" : "h-full", className)}
          >
            {children}
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>,
    rightPanelHost,
  );
}
