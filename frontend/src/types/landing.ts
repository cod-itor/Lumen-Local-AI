/** Types for the marketing landing page (route `/`). */

export type LandingLink = {
  label: string;
  href: string;
  /** Icon name from /public/icons (rendered with <Icon />). */
  icon?: string;
  external?: boolean;
};

export type LandingFeature = {
  id: string;
  title: string;
  description: string;
  chip: string;
  icon: string;
  href: string;
};

export type LandingStep = {
  number: string;
  title: string;
  description: string;
};

export type LandingStat = {
  value: string;
  label: string;
};

export type LandingStackLayer = {
  title: string;
  description: string;
  icon: string;
  /** Highlighted layer (primary fill) with model chips. */
  models?: string[];
};

export type LandingSource = { site: string; title: string; tone: "muted" | "teal" | "yellow" | "blue" };

export type LandingPreviewMessage = {
  question: string;
  /** The live web search view shown while the answer is prepared (wording as in the app). */
  search: {
    /** "Searching the web for “{query}”". */
    label: string;
    query: string;
    read: string;
    skipped: string;
    results: { site: string; title: string; read: boolean }[];
  };
  /** Folded search line once the answer starts ("Searched 4 sites"). */
  searchTrace: string;
  /** `cite`: 1-based number of the source in `sources`. */
  intro: { text: string; cite: number };
  bullets: { title: string; text: string; cite?: number }[];
  sources: LandingSource[];
  sourcesTitle: string;
  /** "Only this search query left your computer: “{query}”". */
  sourcesPrivacy: string;
};

export type LandingPreview = {
  model: string;
  modelState: string;
  modelDetail: string;
  user: { name: string; initials: string; plan: string };
  nav: { label: string; icon: string; active?: boolean; trailing?: boolean }[];
  /** Sidebar section headings. */
  sections: { pinned: string; recents: string };
  pinned: string[];
  recents: { title: string; active?: boolean }[];
  tabs: { label: string; icon: string; active?: boolean }[];
  /** Sidebar body when the Documents tab is open. */
  documents: {
    files: { name: string; kind: "pdf" | "docx" | "md" | "txt"; meta: string; embedding?: boolean }[];
    chats: string[];
  };
  message: LandingPreviewMessage;
  composerPlaceholder: string;
  /** Accessible name of the composer's rules shield. */
  rulesButton: string;
  disclaimer: string;
};

export type ShowcaseSceneId = "chat" | "docs" | "rules" | "learn";

export type ShowcaseScene = {
  id: ShowcaseSceneId;
  /** Rail pill label. */
  label: string;
  icon: string;
  title: string;
  description: string;
  /** What gets typed into the composer and sent. */
  prompt: string;
  /** Index into preview.tabs that's active. */
  tab: number;
  /** Index into preview.nav that's highlighted, or -1. */
  nav: number;
  /** Sidebar item (pinned or recent title) that's highlighted. */
  recent: string;
  model: string;
  modelDetail: string;
  /** Two captions: while the answer arrives, then once it's finished. */
  beats: [string, string];
  /** Floating callout beside the window. */
  chip: { label: string; icon: string };
};

/** Scroll-driven product demo under the hero: one scene per workspace. */
export type LandingShowcase = {
  railLabel: string;
  thinking: string;
  /** Caption while the prompt is typed, sent and thought about. */
  opening: string;
  /** Caption while the pointer opens the next workspace: "Opening {label}". */
  switchTo: string;
  scenes: ShowcaseScene[];
  learn: {
    path: string;
    stepOf: string;
    steps: string[];
    current: number;
    quizLabel: string;
    question: string;
    options: string[];
    correct: number;
    correctLabel: string;
    unlocked: string;
  };
  /** The rules scene: an answer in the asked format, then the rules panel (wording as in the app). */
  rules: {
    bullets: { title: string; text: string }[];
    panelTitle: string;
    panelIntro: string;
    webSearch: { title: string; note: string };
    quality: { title: string; rules: string[] };
    safety: { title: string; count: string };
    protection: { title: string; rule: string; locked: string };
    off: string;
    /** Group count chip: "1 off". */
    groupOff: string;
    banner: string;
    bannerDetail: string;
    turnAllOn: string;
  };
  docs: {
    usingLabel: string;
    searching: string;
    files: string[];
    answer: string;
    citation: string;
    fileName: string;
    fileMeta: string;
    heading: string;
    before: string;
    highlight: string;
    after: string;
  };
};

export type LandingContent = {
  nav: LandingLink[];
  hero: {
    badge: string;
    title: [string, string];
    subtitle: string;
    primaryCta: LandingLink;
    secondaryCta: LandingLink;
    languagesLabel: string; // "Language" label beside the switcher
  };
  preview: LandingPreview;
  showcase: LandingShowcase;
  /** Small UI labels used by landing components. */
  ui: {
    logIn: string;
    getStarted: string;
    home: string;
  };
  /** "Bring your own model": where the model can run, and Model Test. */
  models: {
    eyebrow: string;
    title: string;
    subtitle: string;
    items: { id: string; title: string; description: string; chip: string; icon: string }[];
    test: { title: string; description: string; chip: string; link: LandingLink };
  };
  features: {
    eyebrow: string;
    title: string;
    subtitle: string;
    items: LandingFeature[];
  };
  steps: {
    eyebrow: string;
    title: string;
    items: LandingStep[];
  };
  privacy: {
    eyebrow: string;
    title: [string, string];
    body: string;
    points: string[];
    stats: LandingStat[];
    stack: LandingStackLayer[];
    note: string;
  };
  /** Setup band: the README commands, word for word. */
  setup: {
    eyebrow: string;
    title: string;
    subtitle: string;
    /** Terminal lines exactly as README.md gives them. */
    commands: { command: string; comment: string }[];
    more: string;
    moreCommands: string[];
    link: LandingLink;
    /** One-line install (install.sh) and the `lumen` command; the README commands go in the "by hand" fold. */
    install: {
      lead: string;
      oneLine: string;
      steps: { command: string; text: string }[];
      byHand: string;
      /** Shown before the README commands in the fold (clone first). */
      cloneCommands: { command: string; comment: string }[];
      copy: string;
      copied: string;
      /** "Copy {command}" for screen readers. */
      copyLabel: string;
    };
  };
  cta: {
    title: string;
    subtitle: string;
    primary: LandingLink;
    secondary: LandingLink;
  };
  footer: {
    tagline: string;
    links: LandingLink[];
    disclaimer: string;
    copyright: string;
  };
};
