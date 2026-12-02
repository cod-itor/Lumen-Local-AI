"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { format } from "@/i18n/messages";
import { useMessages } from "@/i18n/provider";

/** "Delete this page?" with a real confirm. `onConfirm` throws to show the error line. */
export function DeletePageDialog({
  title,
  hasChat,
  open,
  onClose,
  onConfirm,
}: {
  title: string;
  /** The page came from a chat: the text says that chat stays. */
  hasChat: boolean;
  open: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const m = useMessages().pages;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(false);
  if (open !== shown) {
    setShown(open);
    if (open) {
      setBusy(false);
      setFailed(false);
    }
  }

  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await onConfirm();
      onClose();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{m.list.deleteTitle}</DialogTitle>
          <DialogDescription>{format(hasChat ? m.list.deleteBodyChat : m.list.deleteBody, { title })}</DialogDescription>
        </DialogHeader>
        {failed && (
          <p role="alert" className="text-[13px] text-destructive">
            {m.errors.generic}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {m.list.cancel}
          </Button>
          <Button type="button" variant="destructive" onClick={() => void confirm()} disabled={busy}>
            {m.list.deleteConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Rename from the list: trimmed, 1 to 200 characters; empty becomes "Untitled page". */
export function RenamePageDialog({
  title,
  open,
  onClose,
  onSave,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  onSave: (title: string) => Promise<void>;
}) {
  const m = useMessages().pages;
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(false);
  if (open !== shown) {
    setShown(open);
    if (open) {
      setName(title);
      setBusy(false);
      setFailed(false);
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFailed(false);
    try {
      await onSave(name.trim() || m.header.untitled);
      onClose();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{m.list.renameTitle}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            value={name}
            maxLength={200}
            aria-label={m.header.titleLabel}
            placeholder={m.header.titlePlaceholder}
            onChange={(e) => setName(e.target.value)}
          />
          {failed && (
            <p role="alert" className="text-[13px] text-destructive">
              {m.errors.generic}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {m.list.cancel}
            </Button>
            <Button type="submit" disabled={busy}>
              {m.list.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
