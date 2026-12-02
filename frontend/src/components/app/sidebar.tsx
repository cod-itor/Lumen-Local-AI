"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { LogOut, MoveHorizontal, Settings } from "lucide-react";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { useTheme } from "next-themes";
import { Icon } from "@/components/icon";
import { NewDocsChatDialog } from "@/components/documents/new-docs-chat";
import { NewPagePencil } from "@/components/pages/new-page-pencil";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LOCALE_LABEL, LOCALES, isLocale } from "@/i18n/config";
import { setLocale, useLocale, useMessages } from "@/i18n/provider";
import { useSession } from "@/lib/session";
import { openSettings } from "@/lib/settings-modal";
import { cn } from "@/lib/utils";
import type { ModelStatus, User } from "@/types";
import { ResizeHandle, useResizableWidth } from "./resize-handle";
import { useShell } from "./shell-context";
import { DUR, EASE } from "@/lib/motion";


/* ------------------------------------------------------------------ frame */

/**
 * Glass sidebar frame shared by every section (Figma "Left Sidebar · Chat |
 * Documents | Image"): logo row, a section-specific body, model status, account.
 */
export function SidebarFrame({
  body,
  status,
  user,
}: {
  body: React.ReactNode;
  status: ModelStatus;
  user: User;
}) {
  const { isDesktop, sidebarOpen, mobileNavOpen, setMobileNavOpen, toggleSidebar } = useShell();
  const m = useMessages().app.sidebar;
  // Reduce motion: the panel opens and closes at once (MotionConfig only stops transforms; this is a width change).
  const reduce = useReducedMotion();
  const rs = useResizableWidth({
    storageKey: "lumen:sidebar-width",
    defaultWidth: 272,
    min: 232,
    max: 400,
  });

  const panel = (
    <>
      {/* Logo row */}
      <div className="flex w-full items-center justify-between pb-3 pl-2">
        <Link href="/" className="flex items-center gap-[7px]">
          <Icon name="spark" size={18} className="text-foreground" />
          <span className="text-[17px] font-semibold tracking-[-0.17px] text-foreground">Lumen</span>
        </Link>
        <button
          type="button"
          aria-label={m.close}
          onClick={toggleSidebar}
          className="flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors hover:bg-accent"
        >
          <Icon name="panel" size={17} />
        </button>
      </div>

      {/* Section body: nav + lists */}
      <div className="flex min-h-0 w-full flex-1 flex-col gap-[2px] overflow-y-auto [scrollbar-width:none]">
        {body}
      </div>

      <ModelStatusCard status={status} />
      <AccountRow user={user} />
    </>
  );

  // Mobile / tablet: slide-in drawer over the content.
  if (!isDesktop) {
    return (
      <AnimatePresence>
        {mobileNavOpen && (
          <>
            <motion.div
              key="backdrop"
              aria-hidden
              onClick={() => setMobileNavOpen(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR.base }}
              className="fixed inset-0 z-40 bg-black/45"
            />
            <motion.aside
              key="drawer"
              aria-label={m.label}
              initial={{ x: "-105%" }}
              animate={{ x: 0 }}
              exit={{ x: "-105%" }}
              transition={{ duration: DUR.base, ease: EASE }}
              className="glass fixed inset-y-2 left-2 z-50 flex w-[min(300px,calc(100vw-48px))] flex-col gap-[2px] rounded-[28px] bg-background/80 px-3 pt-4 pb-[14px]"
            >
              {panel}
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {sidebarOpen && (
        <motion.div
          key="sidebar"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: rs.width + 16, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={rs.dragging || reduce ? { duration: 0 } : { duration: DUR.slow, ease: EASE }}
          className="relative h-full shrink-0 overflow-hidden"
        >
          <motion.aside
            aria-label={m.label}
            initial={{ x: -24 }}
            animate={{ x: 0 }}
            exit={{ x: -24 }}
            transition={{ duration: DUR.slow, ease: EASE }}
            style={{ width: rs.width }}
            className="glass flex h-full flex-col gap-[2px] rounded-[28px] px-3 pt-4 pb-[14px]"
          >
            {panel}
          </motion.aside>
          <ResizeHandle side="right" label={m.resize} className="right-[2px]" {...rs} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Shown in place of the sidebar when it's closed (Figma "Sidebar Closed · Controls"). */
export function SidebarClosedControls() {
  const { isDesktop, sidebarOpen, toggleSidebar } = useShell();
  const m = useMessages().app.sidebar;
  const show = !isDesktop || !sidebarOpen;
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          key="closed-controls"
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: DUR.base, ease: EASE }}
          className="glass flex h-[42px] w-[76px] shrink-0 items-center justify-center gap-[2px] rounded-[16px] p-1"
        >
          <button
            type="button"
            aria-label={m.open}
            onClick={toggleSidebar}
            className="flex size-[32px] items-center justify-center rounded-[12px] text-icon transition-colors hover:bg-accent"
          >
            <Icon name="panel" size={17} />
          </button>
          <NewForTab />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * The pencil means "new" for the tab you are in (owner): a new chat in Chat, the files picker in Documents, a new
 * session in Image, the goal field in Learn.
 */
function NewForTab() {
  const pathname = usePathname();
  const msgs = useMessages();
  const [picking, setPicking] = useState(false);
  const cls = "flex size-[32px] items-center justify-center rounded-[12px] text-icon transition-colors hover:bg-accent";
  const pencil = <Icon name="edit" size={17} />;
  if (pathname.startsWith("/documents")) {
    return (
      <>
        <button type="button" aria-label={msgs.app.documents.newChat.button} onClick={() => setPicking(true)} className={cls}>
          {pencil}
        </button>
        <NewDocsChatDialog open={picking} onOpenChange={setPicking} />
      </>
    );
  }
  if (pathname.startsWith("/pages")) {
    return <NewPagePencil className={cls}>{pencil}</NewPagePencil>;
  }
  if (pathname.startsWith("/image")) {
    return (
      <Link href="/image" aria-label={msgs.app.sidebar.newImage} className={cls}>
        {pencil}
      </Link>
    );
  }
  if (pathname.startsWith("/learn")) {
    return (
      <button
        type="button"
        aria-label={msgs.app.learn.live.newGoal}
        onClick={() => {
          const field = document.getElementById("learn-goal");
          field?.scrollIntoView({ block: "nearest" });
          field?.focus();
        }}
        className={cls}
      >
        {pencil}
      </button>
    );
  }
  return (
    <Link href="/chat" aria-label={msgs.app.sidebar.newChat} className={cls}>
      {pencil}
    </Link>
  );
}

/* ------------------------------------------------------------ list pieces */

/** Figma "Sidebar/Nav Item": 40px row, 20px icon, 14.5px label. */
export function SidebarNavItem({
  href,
  icon,
  label,
  active,
  trailing,
  onClick,
}: {
  href?: string;
  icon: string;
  label: string;
  active?: boolean;
  trailing?: React.ReactNode;
  onClick?: () => void;
}) {
  const className = cn(
    "relative flex h-10 w-full shrink-0 items-center gap-3 rounded-[12px] pr-2 pl-[10px] text-left transition-colors",
    !active && "hover:bg-accent/60",
  );
  const content = (
    <>
      {active && (
        <motion.span
          layoutId="sidebar-active"
          transition={{ type: "spring", stiffness: 500, damping: 40 }}
          className="absolute inset-0 rounded-[12px] bg-nav-active shadow-soft"
        />
      )}
      <span className="relative flex size-5 items-center justify-center">
        <Icon name={icon} size={19} className="text-foreground-tertiary" />
      </span>
      <span className="relative min-w-0 flex-1 text-[14.5px] text-foreground">{label}</span>
      {trailing && <span className="relative">{trailing}</span>}
    </>
  );
  return href ? (
    <Link href={href} className={className} aria-current={active ? "page" : undefined}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  );
}

/** Figma "Section · Pinned / Recents": collapsible group header with caret. */
export function SidebarSection({
  title,
  children,
  defaultOpen = true,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="flex w-full flex-col gap-[2px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-1 pt-[18px] pb-[6px] pl-[10px] text-left"
      >
        <span className="text-[12.5px] font-medium text-subtle">{title}</span>
        <motion.span animate={{ rotate: open ? 0 : -90 }} transition={{ duration: DUR.base }}>
          <Icon name="caret" size={10} className="text-subtle" />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: DUR.base, ease: EASE }}
            className="flex flex-col gap-[2px] overflow-hidden"
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Figma "Sidebar/History Item": 34px row, 13.5px truncated label. */
export function SidebarHistoryItem({
  href,
  label,
  active,
  trailing,
}: {
  href: string;
  label: string;
  active?: boolean;
  trailing?: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex h-[34px] w-full shrink-0 items-center gap-2 rounded-[10px] px-[10px] transition-colors",
        !active && "hover:bg-accent/60",
      )}
    >
      {active && (
        <motion.span
          layoutId="sidebar-active"
          transition={{ type: "spring", stiffness: 500, damping: 40 }}
          className="absolute inset-0 rounded-[10px] bg-nav-active shadow-soft"
        />
      )}
      <span className="relative min-w-0 flex-1 truncate text-[13.5px] text-foreground-secondary">
        {label}
      </span>
      {trailing && <span className="relative shrink-0">{trailing}</span>}
    </Link>
  );
}

/* --------------------------------------------------------------- footer */

function ModelStatusCard({ status }: { status: ModelStatus }) {
  const labels = useMessages().app.sidebar.status;
  const dot =
    status.state === "ready"
      ? "bg-success"
      : status.state === "loading"
        ? "bg-yellow"
        : status.state === "unavailable"
          ? "bg-destructive"
          : "bg-subtle";
  return (
    <div className="glass mt-2 flex w-full shrink-0 flex-col gap-[3px] rounded-[14px] px-3 py-[10px]">
      <div className="flex w-full items-center gap-[7px]">
        <span className={cn("size-2 shrink-0 rounded-full", dot)} />
        <span className="min-w-0 flex-1 text-[12.5px] font-medium text-foreground">
          {status.name}
        </span>
        <span
          className={cn(
            "shrink-0 text-[11.5px]",
            status.state === "ready" ? "text-success-foreground" : "text-muted-foreground",
          )}
        >
          {labels[status.state]}
        </span>
      </div>
      <span className="text-[11px] text-muted-foreground">{status.detail}</span>
    </div>
  );
}

function AccountRow({ user }: { user: User }) {
  const { theme, setTheme } = useTheme();
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const { logout } = useSession();
  const { setMobileNavOpen, setChatWidthOpen } = useShell();
  const messages = useMessages();
  const m = messages.app.sidebar.account;
  const locale = useLocale();
  return (
    <div className="flex w-full shrink-0 items-center gap-[10px] pt-[10px] pl-[6px]">
      <span className="flex size-[34px] shrink-0 items-center justify-center rounded-[17px] bg-brand-gradient text-[12px] font-semibold text-white">
        {user.initials}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px whitespace-nowrap">
        <span className="text-[13px] font-medium text-foreground">{user.name}</span>
        <span className="text-[11px] text-muted-foreground">{user.plan}</span>
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={settingsTrigger}
          aria-label={m.settings}
          className="flex size-[30px] items-center justify-center rounded-[15px] text-icon transition-colors hover:bg-accent data-[popup-open]:bg-accent"
        >
          <Icon name="sliders" size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{m.appearance}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(String(v))}>
              <DropdownMenuRadioItem value="dark">{m.dark}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="light">{m.light}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{messages.common.language}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={locale} onValueChange={(v) => isLocale(v) && setLocale(v)}>
              {LOCALES.map((l) => (
                <DropdownMenuRadioItem key={l} value={l} lang={l}>
                  {LOCALE_LABEL[l].native}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{m.layout}</DropdownMenuLabel>
            <DropdownMenuItem
              onClick={() => {
                setMobileNavOpen(false);
                setChatWidthOpen(true);
              }}
            >
              <MoveHorizontal />
              {m.chatWidth}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              setMobileNavOpen(false);
              openSettings(undefined, settingsTrigger.current);
            }}
          >
            <Settings />
            {m.settingsAndModels}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void logout()}>
            <LogOut />
            {m.logOut}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
