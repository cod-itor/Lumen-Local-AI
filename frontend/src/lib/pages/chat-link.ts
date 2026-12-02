"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { MessageDto, PageDto } from "@/types/api";
import { runInstruction, type InstructionError } from "./actions";
import { addPageRow } from "./list-store";
import { openDockedPage } from "./dock";
import { requestRun } from "./runner";

/** Why a chat instruction did not run, per message id (this tab only). */
const errors = new Map<string, InstructionError>();
const subs = new Set<() => void>();
const setError = (messageId: string, e: InstructionError) => {
  errors.set(messageId, e);
  subs.forEach((f) => f());
};
export function useInstructionError(messageId: string): InstructionError | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => errors.get(messageId) ?? null,
    () => null,
  );
}

/**
 * The chat side of Pages (§6.13 "Chat link"): an answer that arrives with `meta.page.action = CREATE` while this chat
 * is open docks its page and asks the page to start writing; one with INSTRUCT runs its instruction on the docked page
 * (one Ask Lumen action with the message's `groupId`). Answers already there when the chat loaded never start a run
 * (a run never restarts by itself after a reload).
 */
export function usePageLink(messages: MessageDto[] | null, enabled: boolean) {
  const seen = useRef<Set<string> | null>(null);
  const { provider } = useSession();
  useEffect(() => {
    if (!messages) return;
    if (!seen.current) {
      seen.current = new Set(messages.map((x) => x.id));
      return;
    }
    for (const msg of messages) {
      if (seen.current.has(msg.id)) continue;
      seen.current.add(msg.id);
      const ref = msg.role === "ASSISTANT" ? msg.meta?.page : undefined;
      // Every page Lumen makes is in the Pages list at once (also when this chat is not where it docks).
      if (ref?.action === "CREATE" && ref.pageId) {
        void api.get<PageDto>(`/api/pages/${ref.pageId}`).then(addPageRow, () => undefined);
      }
      if (enabled && ref?.action === "CREATE" && ref.pageId) {
        requestRun(ref.pageId);
        openDockedPage(ref.pageId);
      }
      if (enabled && ref?.action === "INSTRUCT" && ref.pageId && ref.instruction && provider) {
        const label = ref.instruction.text.length > 48 ? `${ref.instruction.text.slice(0, 47)}…` : ref.instruction.text;
        void runInstruction(ref.pageId, provider, ref.instruction, { groupId: ref.groupId, messageId: msg.id }, label).then(
          (e) => e && setError(msg.id, e),
        );
      }
    }
  }, [messages, enabled, provider]);
}
