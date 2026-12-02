import type { Localized } from "@/i18n/config";
import type { LandingContent } from "@/types/landing";

/**
 * Landing page copy. Every claim here must be true of the app and checkable in the repo (README, CLAUDE.md, rules/):
 * no "100% offline" (web search goes out), image drawing is optional and Apple Silicon only, read aloud does not exist,
 * nothing is hosted. The README commands are quoted word for word.
 */

const GITHUB = "https://github.com/cod-itor/Lumen-Local-AI";

/** README.md "Quick start", word for word (code, so the same in both languages). */
const COMMANDS = [
  { command: "./setup.sh --check", comment: "# only check this computer: tools, memory, disk, ports (changes nothing)" },
  { command: "./setup.sh", comment: "# checks, asks which features you want, then installs only those" },
  {
    command: "./start.sh",
    comment: "# starts everything and opens http://localhost:3000 — Ctrl+C stops it (logs in logs/)",
  },
];
const MORE_COMMANDS = ["./start.sh --status", "./start.sh --stop"];
/** The one-line installer (install.sh in the repo) and the `lumen` command it adds. */
const INSTALL_LINE = "curl -fsSL https://raw.githubusercontent.com/cod-itor/Lumen-Local-AI/main/install.sh | sh";
const CLONE = [
  { command: "git clone https://github.com/cod-itor/Lumen-Local-AI.git", comment: "" },
  { command: "cd Lumen-Local-AI", comment: "" },
];

const en: LandingContent = {
  nav: [
    { label: "Features", href: "#features" },
    { label: "Your model", href: "#models" },
    { label: "Privacy", href: "#privacy" },
    { label: "Set up", href: "#setup" },
  ],
  hero: {
    badge: "Runs on your own computer",
    title: ["Your private AI", "study partner"],
    subtitle:
      "Bring any model. Lumen puts it inside a harness: rules you can see and switch, guardrails, web search with sources and answers checked against your documents, in Khmer and English, on your own computer.",
    primaryCta: { label: "Get started, it’s free", href: "/signup" },
    secondaryCta: { label: "See how it works", href: "#how-it-works", icon: "landing-play" },
    languagesLabel: "Language",
  },
  preview: {
    model: "llama3.2",
    modelState: "Ready",
    modelDetail: "Runs on this computer",
    user: { name: "Sokha Kim", initials: "SK", plan: "sokha@example.com" },
    nav: [
      { label: "New chat", icon: "nav-plus" },
      { label: "Search", icon: "nav-search" },
      { label: "Projects", icon: "nav-projects", trailing: true },
      { label: "Learning paths", icon: "nav-cap" },
    ],
    sections: { pinned: "Pinned", recents: "Recents" },
    pinned: ["Khmer grammar: verb tenses", "Exam prep · Biology"],
    recents: [
      { title: "Photosynthesis explained simply" },
      { title: "The water cycle in 3 bullets" },
      { title: "World War II timeline" },
      { title: "Python loops practice quiz" },
      { title: "Learn Python · Step 3" },
      { title: "Essay outline: climate change" },
    ],
    tabs: [
      { label: "Chat", icon: "msg" },
      { label: "Documents", icon: "file" },
      { label: "Image", icon: "image" },
    ],
    documents: {
      files: [
        { name: "Biology_Ch2_Cells.pdf", kind: "pdf", meta: "18 pages · Ready" },
        { name: "Lecture_04.docx", kind: "docx", meta: "9 pages · Ready" },
        { name: "My_notes.md", kind: "md", meta: "Ready" },
        { name: "Physics_Lecture_05.pdf", kind: "pdf", meta: "Embedding… 64%", embedding: true },
        { name: "History_Timeline.txt", kind: "txt", meta: "Ready" },
      ],
      chats: ["What does the cell membrane do?", "Explain chapter 2 simply", "Summarize physics lecture 5"],
    },
    message: {
      question: "Explain how photosynthesis works in simple terms.",
      search: {
        label: "Searching the web for “{query}”",
        query: "Explain how photosynthesis works in simple terms",
        read: "Read",
        skipped: "Skipped",
        results: [
          { site: "en.wikipedia.org", title: "Photosynthesis", read: true },
          { site: "khanacademy.org", title: "Photosynthesis: an overview", read: true },
          { site: "nationalgeographic.org", title: "Photosynthesis", read: true },
          { site: "youtube.com", title: "Photosynthesis in 3 minutes", read: false },
          { site: "britannica.com", title: "Photosynthesis: definition and process", read: true },
        ],
      },
      searchTrace: "Searched 4 sites",
      intro: {
        text: "Photosynthesis is how plants make their own food. They use sunlight as energy to turn water and carbon dioxide into sugar, and give off oxygen along the way.",
        cite: 1,
      },
      bullets: [
        { title: "Light.", text: "Chlorophyll in the leaves captures sunlight.", cite: 2 },
        { title: "Water and CO₂.", text: "Roots pull up water and leaves take in carbon dioxide.", cite: 3 },
        { title: "Food and oxygen.", text: "The plant makes glucose and releases oxygen.", cite: 4 },
      ],
      sources: [
        { site: "en.wikipedia.org", title: "Photosynthesis", tone: "muted" },
        { site: "khanacademy.org", title: "Photosynthesis: an overview", tone: "teal" },
        { site: "nationalgeographic.org", title: "Photosynthesis", tone: "yellow" },
        { site: "britannica.com", title: "Photosynthesis: definition and process", tone: "blue" },
      ],
      sourcesTitle: "Sources",
      sourcesPrivacy: "Only this search query left your computer: “{query}”",
    },
    composerPlaceholder: "Ask a follow-up",
    rulesButton: "Rules",
    disclaimer: "AI can make mistakes. Check sources.",
  },
  showcase: {
    railLabel: "See each workspace",
    thinking: "Thinking…",
    opening: "Asking your model",
    switchTo: "Next: {label}",
    scenes: [
      {
        id: "chat",
        label: "Chat",
        icon: "msg",
        title: "Watch it search, then read the sources",
        description: "Web search is on by default. You see what it searched and read, and the sources sit beside the answer.",
        prompt: "Explain how photosynthesis works in simple terms.",
        tab: 0,
        nav: -1,
        recent: "Photosynthesis explained simply",
        model: "llama3.2",
        modelDetail: "Runs on this computer",
        beats: ["Searching, then answering with sources", "Every point has a numbered source"],
        chip: { label: "4 pages read, 1 skipped", icon: "landing-check" },
      },
      {
        id: "docs",
        label: "Your documents",
        icon: "file",
        title: "Ask across your own materials",
        description: "Pick the files to use. Answers cite the exact passage and open it in the viewer.",
        prompt: "What does the cell membrane do?",
        tab: 1,
        nav: -1,
        recent: "What does the cell membrane do?",
        model: "llama3.2",
        modelDetail: "Files stay on this computer",
        beats: ["Searching the files you picked", "Quoted from your own notes"],
        chip: { label: "Cites the exact page", icon: "landing-check" },
      },
      {
        id: "rules",
        label: "Rules",
        icon: "landing-lock",
        title: "See every rule, and switch them yourself",
        description: "Lumen applies the same rules to every model. Turn one off to see what your model does without it.",
        prompt: "Explain the water cycle in exactly 3 bullets.",
        tab: 0,
        nav: -1,
        recent: "The water cycle in 3 bullets",
        model: "llama3.2",
        modelDetail: "Runs on this computer",
        beats: ["Answering in the format you asked for", "Switch a rule off, and new answers say so"],
        chip: { label: "40 rules · 11 always on", icon: "landing-tick" },
      },
      {
        id: "learn",
        label: "Learning path",
        icon: "nav-cap",
        title: "Learn step by step, with a quiz at each step",
        description: "Tell it your goal. It builds a path, teaches one step at a time and unlocks the next when you pass.",
        prompt: "Teach me Python loops, step by step.",
        tab: 0,
        nav: 3,
        recent: "Learn Python · Step 3",
        model: "llama3.2",
        modelDetail: "Runs on this computer",
        beats: ["Building your learning path", "Pass the quiz, unlock the next step"],
        chip: { label: "Next step unlocks at 70%", icon: "landing-tick" },
      },
    ],
    learn: {
      path: "Python loops",
      stepOf: "Step 3 of 5",
      steps: ["Variables", "Lists", "For loops", "While loops", "Mini project"],
      current: 2,
      quizLabel: "Quick check",
      question: "How many times does print run?  for i in range(3): print(i)",
      options: ["2 times", "3 times", "4 times"],
      correct: 1,
      correctLabel: "Correct! range(3) gives 0, 1 and 2.",
      unlocked: "Step 4 unlocked",
    },
    rules: {
      bullets: [
        { title: "Evaporation:", text: "the sun heats water in seas and lakes, and it rises as vapour." },
        { title: "Condensation:", text: "the vapour cools high in the sky and forms clouds." },
        { title: "Precipitation:", text: "water falls back as rain or snow and flows to the sea again." },
      ],
      panelTitle: "Rules for the AI",
      panelIntro: "Lumen applies these rules to every answer, whichever model you use.",
      webSearch: {
        title: "Web search",
        note: "While on, your questions are sent to public search engines through Lumen's search service.",
      },
      quality: {
        title: "Answer quality",
        rules: ["Follow the format you ask for", "Check answers against sources", "Tidy formatting"],
      },
      safety: { title: "Safety", count: "16 rules" },
      protection: { title: "Protection", rule: "Safe links only", locked: "Always on" },
      off: "Off",
      groupOff: "1 off",
      banner: "1 rule is off.",
      bannerDetail: "New answers show a “rules off” mark.",
      turnAllOn: "Turn everything back on",
    },
    docs: {
      usingLabel: "Using 3 of 5 materials",
      searching: "Searched 3 files",
      files: ["Biology_Ch2_Cells.pdf", "Lecture_04.docx", "My_notes.md"],
      answer:
        "The cell membrane controls what enters and leaves the cell. It lets water, nutrients and oxygen in, and keeps harmful things out.",
      citation: "Biology_Ch2_Cells.pdf · p.3",
      fileName: "Biology_Ch2_Cells.pdf",
      fileMeta: "Page 3 of 18",
      heading: "2.1 The cell membrane",
      before: "Every cell is surrounded by a thin, flexible layer. ",
      highlight: "The membrane is selectively permeable: it controls which substances enter and leave the cell.",
      after: " It is made of a double layer of lipids with proteins that act as gates.",
    },
  },
  ui: {
    logIn: "Log in",
    getStarted: "Get started",
    home: "Lumen home",
  },
  models: {
    eyebrow: "YOUR MODEL",
    title: "Bring any model. Keep the same rules.",
    subtitle:
      "Lumen is the harness around the model: it reads the question, finds the evidence and checks the answer. The model can run in any of three places.",
    items: [
      {
        id: "browser",
        title: "In your browser",
        description:
          "Download a small model into your browser once. It runs on your own graphics chip with WebLLM, so there is nothing to install.",
        chip: "Qwen 3.5 · Llama 3.2 · Gemma 4",
        icon: "landing-monitor",
      },
      {
        id: "ollama",
        title: "Your own Ollama",
        description:
          "Connect the Ollama on your computer and use any model you have pulled. Your browser talks to it directly on this computer.",
        chip: "localhost:11434",
        icon: "landing-cpu",
      },
      {
        id: "builtin",
        title: "Built in",
        description: "Run Lumen on your own computer and it answers with llama3.2 through Ollama, ready after setup.",
        chip: "llama3.2 · 3B",
        icon: "spark",
      },
    ],
    test: {
      title: "Model Test",
      description:
        "Scores any model inside the same harness: 48 test cases on safety, grounding in sources, following instructions, JSON, tools and Khmer. Graded by code, never by another AI.",
      chip: "48 cases · graded by code",
      link: { label: "Open Model Test", href: "/test" },
    },
  },
  features: {
    eyebrow: "FEATURES",
    title: "Everything a study session needs",
    subtitle:
      "Each workspace does one job, and the same harness checks every answer, so even small models give answers you can check.",
    items: [
      {
        id: "web",
        title: "Web search with sources",
        description:
          "On by default. Watch it search and read the pages, then get an answer with numbered sources beside it. Turn it off in Rules.",
        chip: "[1] [2] sources",
        icon: "landing-feature-globe",
        href: "/chat",
      },
      {
        id: "documents",
        title: "Ask your documents",
        description:
          "Upload PDF, DOCX, TXT or Markdown. Answers cite the passage and highlight it, or say the answer is not in your files.",
        chip: "PDF · DOCX · TXT · MD",
        icon: "landing-feature-file",
        href: "/documents",
      },
      {
        id: "format",
        title: "Answers in a clear shape",
        description:
          "One clean format whichever model writes: headings and bullets for big questions, and the shape you ask for, like 3 bullets or a table.",
        chip: "Same format for every model",
        icon: "landing-check",
        href: "/chat",
      },
      {
        id: "learn",
        title: "Learn step by step",
        description:
          "Tell it your goal. It asks a few questions, builds a plan you approve, then quizzes you at every step.",
        chip: "Next step unlocks at 70%",
        icon: "landing-feature-cap",
        href: "/learn",
      },
      {
        id: "khmer",
        title: "Khmer and English",
        description:
          "Ask in either language and get the answer in Khmer, English or both. Speak your question with the microphone in either language.",
        chip: "Voice input · EN + KM",
        icon: "landing-lang",
        href: "/chat",
      },
      {
        id: "image",
        title: "Images (optional)",
        description:
          "Describe an idea, approve the improved prompt, then remove the background. Drawing needs the optional image model on an Apple Silicon Mac.",
        chip: "Optional · Apple Silicon",
        icon: "landing-feature-image",
        href: "/image",
      },
    ],
  },
  steps: {
    eyebrow: "HOW IT WORKS",
    title: "Your model writes. Lumen checks.",
    items: [
      {
        number: "01",
        title: "Lumen reads your question",
        description:
          "It checks the message against the safety rules and decides what is needed: a plain answer, your documents or a web search.",
      },
      {
        number: "02",
        title: "Your model writes",
        description:
          "The model you picked answers, in your browser, in your own Ollama or the built-in llama3.2, with only the evidence it needs.",
      },
      {
        number: "03",
        title: "Lumen checks the answer",
        description:
          "Code checks it against the rules, the sources and the format you asked for, and asks the model again when it falls short.",
      },
    ],
  },
  privacy: {
    eyebrow: "PRIVACY",
    title: ["Runs on your computer.", "Private by design."],
    body: "Lumen runs on your own computer. Your account, chats and files are stored there, and the model runs on it or inside your browser.",
    points: [
      "Chats, documents and accounts stay on your computer",
      "The model runs on your computer or inside your browser",
      "Web search sends only the search words, and you can turn it off in Rules",
      "Every answer shows its sources, with regenerate and edit",
    ],
    stats: [
      { value: "3B", label: "model built in" },
      { value: "16 GB", label: "M1 Pro it was built and tested on" },
      { value: "0", label: "chats uploaded" },
    ],
    stack: [
      { title: "Your browser", description: "Chat, documents and lessons in one place", icon: "landing-monitor" },
      {
        title: "Lumen on your computer",
        description: "Accounts, history and files stay local",
        icon: "landing-lock",
      },
      {
        title: "Models",
        description: "Your model, plus small helpers loaded when needed",
        icon: "landing-cpu",
        models: ["llama3.2 or your model", "EmbeddingGemma", "NLLB-200", "Whisper", "FLUX.2 klein (optional)"],
      },
    ],
    note: "Web search sends only the search words, through Lumen's search service",
  },
  setup: {
    eyebrow: "SET UP",
    title: "Install it on your laptop",
    subtitle:
      "Lumen is open source. One line installs it, then type lumen to start it. macOS and Linux (Windows through WSL). It needs git. Setup downloads the models, so the first run takes a while. Built and tested on an M1 Pro Mac with 16 GB.",
    commands: COMMANDS,
    more: "From another terminal:",
    moreCommands: MORE_COMMANDS,
    link: { label: "See the code on GitHub", href: GITHUB, icon: "landing-code", external: true },
    install: {
      lead: "Paste this into a terminal:",
      oneLine: INSTALL_LINE,
      steps: [
        { command: "lumen setup", text: "scans your computer and lets you choose what to install" },
        { command: "lumen", text: "starts Lumen and opens it in your browser" },
      ],
      byHand: "Or do it by hand",
      cloneCommands: CLONE,
      copy: "Copy",
      copied: "Copied",
      copyLabel: "Copy {command}",
    },
  },
  cta: {
    title: "Start learning with your own private AI",
    subtitle: "Free to use. Runs on your own computer. Works in English and Khmer.",
    primary: { label: "Get started, it’s free", href: "/signup" },
    secondary: { label: "Log in", href: "/login" },
  },
  footer: {
    tagline: "Your private AI study partner",
    links: [
      { label: "GitHub", href: GITHUB, icon: "landing-code", external: true },
      { label: "Your model", href: "#models" },
      { label: "Privacy", href: "#privacy" },
      { label: "Set up", href: "#setup" },
    ],
    disclaimer: "AI can make mistakes. Check sources.",
    copyright: "© 2026 Lumen · Built by students",
  },
};

const km: LandingContent = {
  nav: [
    { label: "មុខងារ", href: "#features" },
    { label: "ម៉ូដែលរបស់អ្នក", href: "#models" },
    { label: "ឯកជនភាព", href: "#privacy" },
    { label: "ដំឡើង", href: "#setup" },
  ],
  hero: {
    badge: "ដំណើរការលើកុំព្យូទ័រផ្ទាល់ខ្លួនរបស់អ្នក",
    title: ["ដៃគូសិក្សា AI", "ឯកជនរបស់អ្នក"],
    subtitle:
      "ប្រើម៉ូដែលណាក៏បាន។ Lumen ដាក់វាក្នុងប្រព័ន្ធគ្រប់គ្រងមួយ៖ ច្បាប់ដែលអ្នកមើលឃើញ និងបិទបើកបាន ការការពារសុវត្ថិភាព ការស្វែងរកលើអ៊ីនធឺណិតជាមួយប្រភព និងចម្លើយដែលត្រូវបានពិនិត្យជាមួយឯកសាររបស់អ្នក ជាភាសាខ្មែរ និងអង់គ្លេស លើកុំព្យូទ័រផ្ទាល់ខ្លួនរបស់អ្នក។",
    primaryCta: { label: "ចាប់ផ្ដើម ដោយឥតគិតថ្លៃ", href: "/signup" },
    secondaryCta: { label: "មើលរបៀបដំណើរការ", href: "#how-it-works", icon: "landing-play" },
    languagesLabel: "ភាសា",
  },
  preview: {
    model: "llama3.2",
    modelState: "រួចរាល់",
    modelDetail: "ដំណើរការលើកុំព្យូទ័រនេះ",
    user: { name: "គឹម សុខា", initials: "SK", plan: "sokha@example.com" },
    nav: [
      { label: "ការជជែកថ្មី", icon: "nav-plus" },
      { label: "ស្វែងរក", icon: "nav-search" },
      { label: "គម្រោង", icon: "nav-projects", trailing: true },
      { label: "ផ្លូវសិក្សា", icon: "nav-cap" },
    ],
    sections: { pinned: "បានខ្ទាស់", recents: "ថ្មីៗ" },
    pinned: ["វេយ្យាករណ៍ខ្មែរ៖ កាលកិរិយាសព្ទ", "ត្រៀមប្រឡង · ជីវវិទ្យា"],
    recents: [
      { title: "ពន្យល់រស្មីសំយោគឱ្យងាយយល់" },
      { title: "វដ្តទឹកក្នុង 3 ចំណុច" },
      { title: "កាលប្បវត្តិសង្គ្រាមលោកលើកទី 2" },
      { title: "លំហាត់ Python loops" },
      { title: "រៀន Python · ជំហានទី 3" },
      { title: "គ្រោងអត្ថបទ៖ ការប្រែប្រួលអាកាសធាតុ" },
    ],
    tabs: [
      { label: "ជជែក", icon: "msg" },
      { label: "ឯកសារ", icon: "file" },
      { label: "រូបភាព", icon: "image" },
    ],
    documents: {
      files: [
        { name: "Biology_Ch2_Cells.pdf", kind: "pdf", meta: "18 ទំព័រ · រួចរាល់" },
        { name: "Lecture_04.docx", kind: "docx", meta: "9 ទំព័រ · រួចរាល់" },
        { name: "My_notes.md", kind: "md", meta: "រួចរាល់" },
        { name: "Physics_Lecture_05.pdf", kind: "pdf", meta: "កំពុងរៀបចំ… 64%", embedding: true },
        { name: "History_Timeline.txt", kind: "txt", meta: "រួចរាល់" },
      ],
      chats: ["តើភ្នាសកោសិកាធ្វើអ្វី?", "ពន្យល់ជំពូកទី 2 ឱ្យងាយយល់", "សង្ខេបមេរៀនរូបវិទ្យាទី 5"],
    },
    message: {
      question: "ពន្យល់ពីរបៀបដែលរស្មីសំយោគដំណើរការ ឱ្យងាយយល់។",
      search: {
        label: "កំពុងស្វែងរកលើអ៊ីនធឺណិតសម្រាប់ “{query}”",
        query: "ពន្យល់ពីរបៀបដែលរស្មីសំយោគដំណើរការ ឱ្យងាយយល់",
        read: "បានអាន",
        skipped: "បានរំលង",
        results: [
          { site: "en.wikipedia.org", title: "Photosynthesis", read: true },
          { site: "khanacademy.org", title: "Photosynthesis: an overview", read: true },
          { site: "nationalgeographic.org", title: "Photosynthesis", read: true },
          { site: "youtube.com", title: "Photosynthesis in 3 minutes", read: false },
          { site: "britannica.com", title: "Photosynthesis: definition and process", read: true },
        ],
      },
      searchTrace: "បានស្វែងរក 4 គេហទំព័រ",
      intro: {
        text: "រស្មីសំយោគ គឺជាវិធីដែលរុក្ខជាតិផលិតអាហារដោយខ្លួនឯង។ វាប្រើពន្លឺព្រះអាទិត្យជាថាមពល ដើម្បីបំប្លែងទឹក និងកាបូនឌីអុកស៊ីត ទៅជាស្ករ ហើយបញ្ចេញអុកស៊ីសែន។",
        cite: 1,
      },
      bullets: [
        { title: "ពន្លឺ។", text: "ក្លរ៉ូភីលក្នុងស្លឹកស្រូបយកពន្លឺព្រះអាទិត្យ។", cite: 2 },
        { title: "ទឹក និង CO₂។", text: "ឫសស្រូបទឹក ហើយស្លឹកស្រូបកាបូនឌីអុកស៊ីត។", cite: 3 },
        { title: "អាហារ និងអុកស៊ីសែន។", text: "រុក្ខជាតិផលិតគ្លុយកូស ហើយបញ្ចេញអុកស៊ីសែន។", cite: 4 },
      ],
      sources: [
        { site: "en.wikipedia.org", title: "Photosynthesis", tone: "muted" },
        { site: "khanacademy.org", title: "Photosynthesis: an overview", tone: "teal" },
        { site: "nationalgeographic.org", title: "Photosynthesis", tone: "yellow" },
        { site: "britannica.com", title: "Photosynthesis: definition and process", tone: "blue" },
      ],
      sourcesTitle: "ប្រភព",
      sourcesPrivacy: "មានតែពាក្យស្វែងរកនេះទេ ដែលបានចេញពីកុំព្យូទ័ររបស់អ្នក៖ “{query}”",
    },
    composerPlaceholder: "សួរសំណួរបន្ថែម",
    rulesButton: "ច្បាប់",
    disclaimer: "AI អាចមានកំហុស។ សូមពិនិត្យប្រភព។",
  },
  showcase: {
    railLabel: "មើលកន្លែងធ្វើការនីមួយៗ",
    thinking: "កំពុងគិត…",
    opening: "កំពុងសួរម៉ូដែលរបស់អ្នក",
    switchTo: "បន្ទាប់៖ {label}",
    scenes: [
      {
        id: "chat",
        label: "ជជែក",
        icon: "msg",
        title: "មើលវាស្វែងរក រួចអានប្រភព",
        description: "ការស្វែងរកលើអ៊ីនធឺណិតបើកជាស្រេច។ អ្នកឃើញអ្វីដែលវាបានស្វែងរក និងបានអាន ហើយប្រភពនៅក្បែរចម្លើយ។",
        prompt: "ពន្យល់ពីរបៀបដែលរស្មីសំយោគដំណើរការ ឱ្យងាយយល់។",
        tab: 0,
        nav: -1,
        recent: "ពន្យល់រស្មីសំយោគឱ្យងាយយល់",
        model: "llama3.2",
        modelDetail: "ដំណើរការលើកុំព្យូទ័រនេះ",
        beats: ["កំពុងស្វែងរក រួចឆ្លើយជាមួយប្រភព", "ចំណុចនីមួយៗមានប្រភពជាលេខ"],
        chip: { label: "បានអាន 4 ទំព័រ រំលង 1", icon: "landing-check" },
      },
      {
        id: "docs",
        label: "ឯកសាររបស់អ្នក",
        icon: "file",
        title: "សួរឆ្លងកាត់ឯកសារផ្ទាល់ខ្លួនរបស់អ្នក",
        description: "ជ្រើសរើសឯកសារដែលត្រូវប្រើ។ ចម្លើយយោងឃ្លាជាក់លាក់ ហើយបើកវានៅក្នុងកម្មវិធីមើល។",
        prompt: "តើភ្នាសកោសិកាធ្វើអ្វី?",
        tab: 1,
        nav: -1,
        recent: "តើភ្នាសកោសិកាធ្វើអ្វី?",
        model: "llama3.2",
        modelDetail: "ឯកសាររក្សាទុកលើកុំព្យូទ័រនេះ",
        beats: ["ស្វែងរកក្នុងឯកសារដែលអ្នកជ្រើស", "ដកស្រង់ពីកំណត់ត្រារបស់អ្នក"],
        chip: { label: "យោងទំព័រជាក់លាក់", icon: "landing-check" },
      },
      {
        id: "rules",
        label: "ច្បាប់",
        icon: "landing-lock",
        title: "មើលច្បាប់ទាំងអស់ ហើយបិទបើកដោយខ្លួនឯង",
        description: "Lumen អនុវត្តច្បាប់ដូចគ្នាលើម៉ូដែលទាំងអស់។ បិទច្បាប់មួយ ដើម្បីមើលថាម៉ូដែលរបស់អ្នកឆ្លើយយ៉ាងណា បើគ្មានច្បាប់នោះ។",
        prompt: "ពន្យល់វដ្តទឹក ក្នុង 3 ចំណុចគត់។",
        tab: 0,
        nav: -1,
        recent: "វដ្តទឹកក្នុង 3 ចំណុច",
        model: "llama3.2",
        modelDetail: "ដំណើរការលើកុំព្យូទ័រនេះ",
        beats: ["ឆ្លើយតាមទម្រង់ដែលអ្នកស្នើ", "បិទច្បាប់មួយ ហើយចម្លើយថ្មីនឹងប្រាប់"],
        chip: { label: "ច្បាប់ 40 · បើកជានិច្ច 11", icon: "landing-tick" },
      },
      {
        id: "learn",
        label: "ផ្លូវសិក្សា",
        icon: "nav-cap",
        title: "រៀនម្ដងមួយជំហាន មានតេស្តគ្រប់ជំហាន",
        description: "ប្រាប់គោលដៅរបស់អ្នក។ វារៀបចំផ្លូវសិក្សា បង្រៀនម្ដងមួយជំហាន ហើយបើកជំហានបន្ទាប់ពេលអ្នកជាប់។",
        prompt: "បង្រៀនខ្ញុំពី Python loops ម្ដងមួយជំហាន។",
        tab: 0,
        nav: 3,
        recent: "រៀន Python · ជំហានទី 3",
        model: "llama3.2",
        modelDetail: "ដំណើរការលើកុំព្យូទ័រនេះ",
        beats: ["រៀបចំផ្លូវសិក្សារបស់អ្នក", "ជាប់តេស្ត ដើម្បីបើកជំហានបន្ទាប់"],
        chip: { label: "ជំហានបន្ទាប់បើកនៅ 70%", icon: "landing-tick" },
      },
    ],
    learn: {
      path: "Python loops",
      stepOf: "ជំហានទី 3 នៃ 5",
      steps: ["អថេរ", "បញ្ជី", "For loops", "While loops", "គម្រោងតូច"],
      current: 2,
      quizLabel: "ពិនិត្យរហ័ស",
      question: "តើ print ដំណើរការប៉ុន្មានដង?  for i in range(3): print(i)",
      options: ["2 ដង", "3 ដង", "4 ដង"],
      correct: 1,
      correctLabel: "ត្រឹមត្រូវ! range(3) ផ្ដល់ 0, 1 និង 2។",
      unlocked: "ជំហានទី 4 បានបើក",
    },
    rules: {
      bullets: [
        { title: "ការហួត៖", text: "ព្រះអាទិត្យកម្ដៅទឹកក្នុងសមុទ្រ និងបឹង ហើយវាឡើងទៅលើជាចំហាយ។" },
        { title: "ការកកើតពពក៖", text: "ចំហាយត្រជាក់នៅលើមេឃខ្ពស់ ហើយក្លាយជាពពក។" },
        { title: "ភ្លៀងធ្លាក់៖", text: "ទឹកធ្លាក់មកវិញជាភ្លៀង ឬព្រិល ហើយហូរទៅសមុទ្រម្ដងទៀត។" },
      ],
      panelTitle: "ច្បាប់សម្រាប់ AI",
      panelIntro: "Lumen អនុវត្តច្បាប់ទាំងនេះលើចម្លើយនីមួយៗ មិនថាអ្នកប្រើម៉ូដែលណាក៏ដោយ។",
      webSearch: {
        title: "ការស្វែងរកលើបណ្តាញ",
        note: "ពេលបើក សំណួររបស់អ្នកត្រូវបានផ្ញើទៅម៉ាស៊ីនស្វែងរកសាធារណៈ តាមរយៈសេវាស្វែងរករបស់ Lumen។",
      },
      quality: {
        title: "គុណភាពចម្លើយ",
        rules: ["ធ្វើតាមទម្រង់ដែលអ្នកស្នើ", "ពិនិត្យចម្លើយជាមួយប្រភព", "ទម្រង់សរសេររៀបរយ"],
      },
      safety: { title: "សុវត្ថិភាព", count: "ច្បាប់ 16" },
      protection: { title: "ការការពារ", rule: "តំណភ្ជាប់សុវត្ថិភាពតែប៉ុណ្ណោះ", locked: "បើកជានិច្ច" },
      off: "បិទ",
      groupOff: "បិទ 1",
      banner: "ច្បាប់ 1 កំពុងបិទ។",
      bannerDetail: "ចម្លើយថ្មីៗនឹងមានសញ្ញា “បិទច្បាប់”។",
      turnAllOn: "បើកច្បាប់ទាំងអស់វិញ",
    },
    docs: {
      usingLabel: "ប្រើ 3 នៃ 5 ឯកសារ",
      searching: "បានស្វែងរក 3 ឯកសារ",
      files: ["Biology_Ch2_Cells.pdf", "Lecture_04.docx", "My_notes.md"],
      answer:
        "ភ្នាសកោសិកាគ្រប់គ្រងអ្វីដែលចូល និងចេញពីកោសិកា។ វាអនុញ្ញាតឱ្យទឹក សារធាតុចិញ្ចឹម និងអុកស៊ីសែនចូល ហើយការពាររបស់ដែលមានគ្រោះថ្នាក់។",
      citation: "Biology_Ch2_Cells.pdf · ទំ.3",
      fileName: "Biology_Ch2_Cells.pdf",
      fileMeta: "ទំព័រ 3 នៃ 18",
      heading: "2.1 ភ្នាសកោសិកា",
      before: "កោសិកានីមួយៗត្រូវបានហ៊ុំព័ទ្ធដោយស្រទាប់ស្ដើង និងបត់បែនបាន។ ",
      highlight: "ភ្នាសមានលក្ខណៈជ្រាបចូលដោយជ្រើសរើស៖ វាគ្រប់គ្រងថាសារធាតុណាខ្លះចូល និងចេញពីកោសិកា។",
      after: " វាផ្សំឡើងពីស្រទាប់ខ្លាញ់ពីរជាន់ ដែលមានប្រូតេអ៊ីនដើរតួជាច្រកទ្វារ។",
    },
  },
  ui: {
    logIn: "ចូលគណនី",
    getStarted: "ចាប់ផ្ដើម",
    home: "ទំព័រដើម Lumen",
  },
  models: {
    eyebrow: "ម៉ូដែលរបស់អ្នក",
    title: "ប្រើម៉ូដែលណាក៏បាន។ ច្បាប់នៅដដែល។",
    subtitle:
      "Lumen ជាប្រព័ន្ធគ្រប់គ្រងជុំវិញម៉ូដែល៖ វាអានសំណួរ រកភស្តុតាង និងពិនិត្យចម្លើយ។ ម៉ូដែលអាចដំណើរការនៅកន្លែងណាមួយក្នុងចំណោមបីកន្លែង។",
    items: [
      {
        id: "browser",
        title: "ក្នុងកម្មវិធីរុករករបស់អ្នក",
        description:
          "ទាញយកម៉ូដែលតូចមួយចូលកម្មវិធីរុករករបស់អ្នកតែម្ដង។ វាដំណើរការលើបន្ទះក្រាហ្វិករបស់អ្នកផ្ទាល់ជាមួយ WebLLM ដូច្នេះមិនចាំបាច់ដំឡើងអ្វីទេ។",
        chip: "Qwen 3.5 · Llama 3.2 · Gemma 4",
        icon: "landing-monitor",
      },
      {
        id: "ollama",
        title: "Ollama ផ្ទាល់ខ្លួនរបស់អ្នក",
        description:
          "ភ្ជាប់ Ollama នៅលើកុំព្យូទ័ររបស់អ្នក ហើយប្រើម៉ូដែលណាមួយដែលអ្នកបានទាញយក។ កម្មវិធីរុករករបស់អ្នកនិយាយជាមួយវាដោយផ្ទាល់លើកុំព្យូទ័រនេះ។",
        chip: "localhost:11434",
        icon: "landing-cpu",
      },
      {
        id: "builtin",
        title: "មានស្រាប់",
        description: "ដំណើរការ Lumen លើកុំព្យូទ័ររបស់អ្នក ហើយវាឆ្លើយដោយ llama3.2 តាមរយៈ Ollama រួចរាល់ក្រោយការដំឡើង។",
        chip: "llama3.2 · 3B",
        icon: "spark",
      },
    ],
    test: {
      title: "Model Test",
      description:
        "ដាក់ពិន្ទុម៉ូដែលណាមួយក្នុងប្រព័ន្ធគ្រប់គ្រងដដែល៖ ករណីតេស្ត 48 លើសុវត្ថិភាព ការផ្អែកលើប្រភព ការធ្វើតាមការណែនាំ JSON ឧបករណ៍ និងភាសាខ្មែរ។ ដាក់ពិន្ទុដោយកូដ មិនមែនដោយ AI ផ្សេងទៀតទេ។",
      chip: "ករណី 48 · ដាក់ពិន្ទុដោយកូដ",
      link: { label: "បើក Model Test", href: "/test" },
    },
  },
  features: {
    eyebrow: "មុខងារ",
    title: "អ្វីៗដែលការសិក្សាត្រូវការ",
    subtitle:
      "កន្លែងធ្វើការនីមួយៗធ្វើការងារតែមួយ ហើយប្រព័ន្ធគ្រប់គ្រងដដែលពិនិត្យគ្រប់ចម្លើយ ដូច្នេះសូម្បីម៉ូដែលតូចៗក៏ផ្ដល់ចម្លើយដែលអ្នកអាចពិនិត្យបាន។",
    items: [
      {
        id: "web",
        title: "ស្វែងរកលើអ៊ីនធឺណិតជាមួយប្រភព",
        description:
          "បើកជាស្រេច។ មើលវាស្វែងរក និងអានទំព័រ រួចទទួលចម្លើយដែលមានប្រភពជាលេខនៅក្បែរ។ បិទវាបាននៅក្នុងច្បាប់។",
        chip: "ប្រភព [1] [2]",
        icon: "landing-feature-globe",
        href: "/chat",
      },
      {
        id: "documents",
        title: "សួរឯកសាររបស់អ្នក",
        description:
          "ផ្ទុកឡើង PDF, DOCX, TXT ឬ Markdown។ ចម្លើយយោងឃ្លា ហើយបន្លិចវា ឬប្រាប់ថាចម្លើយមិនមាននៅក្នុងឯកសាររបស់អ្នកទេ។",
        chip: "PDF · DOCX · TXT · MD",
        icon: "landing-feature-file",
        href: "/documents",
      },
      {
        id: "format",
        title: "ចម្លើយមានរចនាសម្ព័ន្ធច្បាស់",
        description:
          "ទម្រង់ស្អាតតែមួយ មិនថាម៉ូដែលណាសរសេរ៖ ចំណងជើង និងចំណុចសម្រាប់សំណួរធំ និងទម្រង់ដែលអ្នកស្នើ ដូចជា 3 ចំណុច ឬតារាង។",
        chip: "ទម្រង់ដូចគ្នាសម្រាប់គ្រប់ម៉ូដែល",
        icon: "landing-check",
        href: "/chat",
      },
      {
        id: "learn",
        title: "រៀនម្ដងមួយជំហាន",
        description:
          "ប្រាប់គោលដៅរបស់អ្នក។ វាសួរសំណួរពីរបី រៀបចំផែនការដែលអ្នកយល់ព្រម ហើយធ្វើតេស្តអ្នកគ្រប់ជំហាន។",
        chip: "ជំហានបន្ទាប់បើកនៅ 70%",
        icon: "landing-feature-cap",
        href: "/learn",
      },
      {
        id: "khmer",
        title: "ខ្មែរ និងអង់គ្លេស",
        description:
          "សួរជាភាសាណាមួយ ហើយទទួលចម្លើយជាភាសាខ្មែរ អង់គ្លេស ឬទាំងពីរ។ និយាយសំណួររបស់អ្នកតាមមីក្រូហ្វូន ជាភាសាណាមួយក៏បាន។",
        chip: "បញ្ចូលដោយសំឡេង · EN + KM",
        icon: "landing-lang",
        href: "/chat",
      },
      {
        id: "image",
        title: "រូបភាព (ជម្រើស)",
        description:
          "ពិពណ៌នាគំនិតមួយ យល់ព្រម prompt ដែលបានកែលម្អ រួចលុបផ្ទៃខាងក្រោយ។ ការគូររូបត្រូវការម៉ូដែលរូបភាពជាជម្រើស លើ Mac ដែលប្រើ Apple Silicon។",
        chip: "ជម្រើស · Apple Silicon",
        icon: "landing-feature-image",
        href: "/image",
      },
    ],
  },
  steps: {
    eyebrow: "របៀបដំណើរការ",
    title: "ម៉ូដែលរបស់អ្នកសរសេរ។ Lumen ពិនិត្យ។",
    items: [
      {
        number: "01",
        title: "Lumen អានសំណួររបស់អ្នក",
        description:
          "វាពិនិត្យសារជាមួយច្បាប់សុវត្ថិភាព ហើយសម្រេចថាត្រូវការអ្វី៖ ចម្លើយធម្មតា ឯកសាររបស់អ្នក ឬការស្វែងរកលើអ៊ីនធឺណិត។",
      },
      {
        number: "02",
        title: "ម៉ូដែលរបស់អ្នកសរសេរ",
        description:
          "ម៉ូដែលដែលអ្នកជ្រើសឆ្លើយ ក្នុងកម្មវិធីរុករក ក្នុង Ollama របស់អ្នក ឬ llama3.2 ដែលមានស្រាប់ ដោយទទួលបានតែភស្តុតាងដែលវាត្រូវការ។",
      },
      {
        number: "03",
        title: "Lumen ពិនិត្យចម្លើយ",
        description:
          "កូដពិនិត្យវាជាមួយច្បាប់ ប្រភព និងទម្រង់ដែលអ្នកស្នើ ហើយសួរម៉ូដែលម្ដងទៀត ពេលចម្លើយមិនគ្រប់គ្រាន់។",
      },
    ],
  },
  privacy: {
    eyebrow: "ឯកជនភាព",
    title: ["ដំណើរការលើកុំព្យូទ័ររបស់អ្នក។", "ឯកជនតាំងពីដើម។"],
    body: "Lumen ដំណើរការលើកុំព្យូទ័រផ្ទាល់ខ្លួនរបស់អ្នក។ គណនី ការជជែក និងឯកសាររបស់អ្នក ត្រូវបានរក្សាទុកនៅទីនោះ ហើយម៉ូដែលដំណើរការលើវា ឬក្នុងកម្មវិធីរុករករបស់អ្នក។",
    points: [
      "ការជជែក ឯកសារ និងគណនី នៅលើកុំព្យូទ័ររបស់អ្នក",
      "ម៉ូដែលដំណើរការលើកុំព្យូទ័ររបស់អ្នក ឬក្នុងកម្មវិធីរុករករបស់អ្នក",
      "ការស្វែងរកលើអ៊ីនធឺណិតផ្ញើតែពាក្យស្វែងរក ហើយអ្នកអាចបិទវាបាននៅក្នុងច្បាប់",
      "ចម្លើយនីមួយៗបង្ហាញប្រភពរបស់វា ជាមួយការបង្កើតឡើងវិញ និងការកែ",
    ],
    stats: [
      { value: "3B", label: "ម៉ូដែលមានស្រាប់" },
      { value: "16 GB", label: "M1 Pro ដែលវាត្រូវបានបង្កើត និងសាកល្បង" },
      { value: "0", label: "ការជជែកបានផ្ទុកឡើង" },
    ],
    stack: [
      { title: "កម្មវិធីរុករករបស់អ្នក", description: "ការជជែក ឯកសារ និងមេរៀន នៅកន្លែងតែមួយ", icon: "landing-monitor" },
      { title: "Lumen លើកុំព្យូទ័ររបស់អ្នក", description: "គណនី ប្រវត្តិ និងឯកសារ នៅក្នុងម៉ាស៊ីន", icon: "landing-lock" },
      {
        title: "ម៉ូដែល",
        description: "ម៉ូដែលរបស់អ្នក និងម៉ូដែលជំនួយតូចៗ ដែលដំណើរការពេលត្រូវការ",
        icon: "landing-cpu",
        models: ["llama3.2 ឬម៉ូដែលរបស់អ្នក", "EmbeddingGemma", "NLLB-200", "Whisper", "FLUX.2 klein (ជម្រើស)"],
      },
    ],
    note: "ការស្វែងរកលើអ៊ីនធឺណិតផ្ញើតែពាក្យស្វែងរក តាមរយៈសេវាស្វែងរករបស់ Lumen",
  },
  setup: {
    eyebrow: "ដំឡើង",
    title: "ដំឡើងវាលើកុំព្យូទ័រយួរដៃរបស់អ្នក",
    subtitle:
      "Lumen ជាកូដបើកចំហ។ បន្ទាត់មួយដំឡើងវា បន្ទាប់មកវាយ lumen ដើម្បីបើកវា។ macOS និង Linux (Windows តាមរយៈ WSL)។ ត្រូវការ git។ ការដំឡើងទាញយកម៉ូដែល ដូច្នេះការបើកលើកដំបូងចំណាយពេលបន្តិច។ បង្កើត និងសាកល្បងលើ Mac M1 Pro ដែលមាន 16 GB។",
    commands: COMMANDS,
    more: "ពីទែមីណាល់មួយទៀត៖",
    moreCommands: MORE_COMMANDS,
    link: { label: "មើលកូដនៅលើ GitHub", href: GITHUB, icon: "landing-code", external: true },
    install: {
      lead: "បិទភ្ជាប់បន្ទាត់នេះក្នុងទែមីណាល់៖",
      oneLine: INSTALL_LINE,
      steps: [
        { command: "lumen setup", text: "ពិនិត្យកុំព្យូទ័ររបស់អ្នក ហើយឱ្យអ្នកជ្រើសអ្វីដែលត្រូវដំឡើង" },
        { command: "lumen", text: "បើក Lumen ហើយបើកវាក្នុងកម្មវិធីរុករករបស់អ្នក" },
      ],
      byHand: "ឬធ្វើដោយដៃ",
      cloneCommands: CLONE,
      copy: "ចម្លង",
      copied: "បានចម្លង",
      copyLabel: "ចម្លង {command}",
    },
  },
  cta: {
    title: "ចាប់ផ្ដើមរៀនជាមួយ AI ឯកជនរបស់អ្នក",
    subtitle: "ប្រើដោយឥតគិតថ្លៃ។ ដំណើរការលើកុំព្យូទ័រផ្ទាល់ខ្លួនរបស់អ្នក។ ប្រើបានទាំងអង់គ្លេស និងខ្មែរ។",
    primary: { label: "ចាប់ផ្ដើម ដោយឥតគិតថ្លៃ", href: "/signup" },
    secondary: { label: "ចូលគណនី", href: "/login" },
  },
  footer: {
    tagline: "ដៃគូសិក្សា AI ឯកជនរបស់អ្នក",
    links: [
      { label: "GitHub", href: GITHUB, icon: "landing-code", external: true },
      { label: "ម៉ូដែលរបស់អ្នក", href: "#models" },
      { label: "ឯកជនភាព", href: "#privacy" },
      { label: "ដំឡើង", href: "#setup" },
    ],
    disclaimer: "AI អាចមានកំហុស។ សូមពិនិត្យប្រភព។",
    copyright: "© 2026 Lumen · បង្កើតដោយសិស្ស",
  },
};

export const mockLanding: Localized<LandingContent> = { en, km };
