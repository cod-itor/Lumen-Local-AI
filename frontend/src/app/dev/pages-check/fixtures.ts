import type { PageEditorDebug } from "@/lib/pages/editor";
import type { PageEditorHandle, PageProposalDto } from "@/lib/pages/types";

/**
 * Editor fixtures for /dev/pages-check (ticket s0-frontend-editor). Each one sets a document, works on it and reports
 * pass or fail with a short detail. Every Markdown fixture also checks idempotence: serialising twice gives the same text.
 */

export type Result = { group: string; name: string; pass: boolean; detail: string };
export type Timings = { parseMs: number; serialiseMs: number; loadMs: number; bytes: number };

type Ctx = { h: PageEditorHandle; d: PageEditorDebug; root: HTMLElement };

const roundTrip = (h: PageEditorHandle, md: string) => {
  h.setMarkdown(md);
  const once = h.getMarkdown();
  h.setMarkdown(once);
  const twice = h.getMarkdown();
  return { once, twice, stable: once === twice };
};

const show = (s: string) => JSON.stringify(s.length > 160 ? `${s.slice(0, 160)}…` : s);

/** Markdown fixtures: input → exact expected output, or checks on the output. */
const MARKDOWN: {
  group: string;
  name: string;
  md: string;
  expect?: string;
  has?: string[];
  hasNot?: string[];
  match?: RegExp[];
  dom?: { selector: string; count: number }[];
}[] = [
  { group: "round-trip", name: "plain document is unchanged", md: "# Title\n\nA paragraph with *emphasis*, **strong** and `code`.\n\n- one\n- two\n", expect: "# Title\n\nA paragraph with *emphasis*, **strong** and `code`.\n\n- one\n- two\n" },
  { group: "round-trip", name: "markers are fixed (bullets, emphasis, strong, rule)", md: "* a\n* b\n\n_em_ and __strong__\n\n***\n", expect: "- a\n- b\n\n*em* and **strong**\n\n---\n" },
  { group: "round-trip", name: "ordered list numbers increment", md: "1. a\n1. b\n1. c\n", expect: "1. a\n2. b\n3. c\n" },
  { group: "round-trip", name: "setext headings become ATX", md: "Title\n=====\n\nSub\n---\n\ntext\n", expect: "# Title\n\n## Sub\n\ntext\n" },
  { group: "round-trip", name: "CRLF and extra trailing lines normalised", md: "a\r\n\r\nb\r\n\r\n\r\n\r\n", expect: "a\n\nb\n" },
  {
    group: "round-trip",
    name: "GFM table: alignment row, escaped pipe, backticks in cells",
    // GFM needs \| for a pipe even inside code in a table cell.
    md: "| Left | Centre | Right |\n| :--- | :----: | ----: |\n| a \\| b | `x\\|y` | 3 |\n| `code` | **bold** | end |\n",
    has: ["a \\| b", "`x\\|y`", "`code`", "**bold**"],
    match: [/\| :-+ \| :-+: \| -+: \|/],
    dom: [{ selector: "table", count: 1 }, { selector: "td code, th code", count: 2 }],
  },
  {
    group: "round-trip",
    name: "fenced code holding backticks keeps its content",
    md: "````md\n```js\nconst a = `x`;\n```\n````\n",
    has: ["```js\nconst a = `x`;\n```"],
    dom: [{ selector: "pre", count: 1 }],
  },
  {
    group: "round-trip",
    name: "lists nested three deep",
    md: "- one\n  - two\n    - three\n- four\n",
    expect: "- one\n  - two\n    - three\n- four\n",
    dom: [{ selector: "ul ul ul", count: 1 }],
  },
  {
    group: "round-trip",
    name: "task list",
    md: "- [ ] todo\n- [x] done\n",
    has: ["[ ] todo", "[x] done"],
  },
  {
    group: "round-trip",
    name: "link with parentheses in the URL",
    // The serialiser writes the parentheses escaped, \( \), which is the same URL.
    md: "See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) now.\n",
    dom: [{ selector: 'a[href="https://en.wikipedia.org/wiki/Foo_(bar)"]', count: 1 }],
  },
  {
    group: "round-trip",
    name: "hard break survives",
    md: "line one\\\nline two\n",
    dom: [{ selector: "br", count: 1 }],
  },
  {
    group: "round-trip",
    name: "escaped characters stay literal",
    md: "\\*not em\\* and 1\\. not a list and \\# not a heading\n",
    hasNot: ["<em>"],
    dom: [{ selector: "em", count: 0 }, { selector: "ol", count: 0 }, { selector: "h1", count: 0 }],
  },
  {
    group: "round-trip",
    name: "reference links become inline links",
    md: "Read [the docs][d].\n\n[d]: https://example.com/docs\n",
    has: ["[the docs](https://example.com/docs)"],
    hasNot: ["[d]:"],
  },
  {
    group: "round-trip",
    name: "literal HTML is kept as text",
    md: "Inline <span class=\"x\">html</span> here.\n\n<div>block</div>\n",
    has: ['<span class="x">', "<div>block</div>"],
    dom: [{ selector: ".lumen-page-doc span.x", count: 0 }, { selector: ".lumen-page-doc div:not([class])", count: 0 }],
  },
  {
    group: "round-trip",
    name: "strikethrough",
    md: "~~gone~~ text\n",
    has: ["~~gone~~"],
    dom: [{ selector: "del, s", count: 1 }],
  },
  // Plan check correction 3: citation markers must come back unescaped (the export and "keep [n]" checks rely on it).
  {
    group: "round-trip",
    name: "citation markers [1] and [2, 3] survive unescaped",
    md: "Solar is cheap [1]. Storage helps [2, 3].\n",
    expect: "Solar is cheap [1]. Storage helps [2, 3].\n",
    hasNot: ["\\["],
  },
  {
    group: "round-trip",
    name: "escaped bracket that would make a definition stays escaped",
    md: "\\[1]: not a definition\n\nKeep `\\[2]` in code.\n",
    expect: "\\[1]: not a definition\n\nKeep `\\[2]` in code.\n",
  },
  // Rule 4 and 6: images and unsafe links.
  {
    group: "links",
    name: "image becomes a link",
    md: "![a cat](https://example.com/cat.png)\n",
    has: ["[a cat](https://example.com/cat.png)"],
    hasNot: ["!["],
    dom: [{ selector: "img", count: 0 }],
  },
  { group: "links", name: "data: image is dropped (alt text kept)", md: "![x](data:image/png;base64,AAAA)\n", hasNot: ["data:", "!["] },
  { group: "links", name: "javascript: link keeps only its text", md: "[click](javascript:alert(1))\n", expect: "click\n" },
  { group: "links", name: "relative link keeps only its text", md: "[here](/settings)\n", expect: "here\n" },
  { group: "links", name: "mailto link kept", md: "[mail](mailto:a@b.c)\n", expect: "[mail](mailto:a@b.c)\n" },
  // Mixed scripts.
  { group: "khmer", name: "bold Khmer word", md: "**ខ្មែរ** ភាសា\n", dom: [{ selector: "strong", count: 1 }] },
  { group: "khmer", name: "bold between Khmer letters", md: "ក**ខ្មែរ**ក\n", dom: [{ selector: "strong", count: 1 }] },
  { group: "khmer", name: "bold after the Khmer full stop", md: "ប្រយោគ។**ដិត**បន្ទាប់\n", dom: [{ selector: "strong", count: 1 }] },
  { group: "khmer", name: "link next to Khmer letters", md: "ក[ខ្មែរ](https://km.wikipedia.org/)ក\n", dom: [{ selector: 'a[href="https://km.wikipedia.org/"]', count: 1 }] },
  { group: "khmer", name: "U+200B zero-width space kept", md: "ខ្មែរ​ភាសា\n", has: ["​"] },
];

/** Bold that ends in the Khmer full stop right before a letter can only be made in the editor (as Markdown it is not bold). */
function khmerClosingFixture({ h, d, root }: Ctx, out: Result[]) {
  try {
    h.setMarkdown("**ចប់។** ក\n");
    const text = d.plainText();
    d.deleteRange(text.indexOf(" "), text.indexOf(" ") + 1);
    const once = h.getMarkdown();
    h.setMarkdown(once);
    const strong = root.querySelectorAll("strong");
    const twice = h.getMarkdown();
    const pass = strong.length === 1 && strong[0].textContent === "ចប់។" && once === twice && d.plainText() === "ចប់។ក";
    out.push({ group: "khmer", name: "bold ending in the Khmer full stop before a letter re-parses", pass, detail: `${show(once)} · strong ${strong.length} ${show(strong[0]?.textContent ?? "")}` });
  } catch (e) {
    out.push({ group: "khmer", name: "bold ending in the Khmer full stop before a letter re-parses", pass: false, detail: String(e) });
  }
}

async function markdownFixtures({ h, root }: Ctx, out: Result[]) {
  for (const f of MARKDOWN) {
    let pass = true;
    const why: string[] = [];
    try {
      const { once, twice, stable } = roundTrip(h, f.md);
      if (!stable) {
        pass = false;
        why.push(`not idempotent: ${show(once)} → ${show(twice)}`);
      }
      if (f.expect !== undefined && once !== f.expect) {
        pass = false;
        why.push(`got ${show(once)}`);
      }
      for (const s of f.has ?? []) if (!once.includes(s)) { pass = false; why.push(`missing ${show(s)} in ${show(once)}`); }
      for (const s of f.hasNot ?? []) if (once.includes(s)) { pass = false; why.push(`has ${show(s)} in ${show(once)}`); }
      for (const r of f.match ?? []) if (!r.test(once)) { pass = false; why.push(`no ${String(r)} in ${show(once)}`); }
      // DOM checks run on the re-parsed output (it must parse back to the same marks).
      for (const d of f.dom ?? []) {
        const n = root.querySelectorAll(d.selector).length;
        if (n !== d.count) { pass = false; why.push(`${d.selector}: ${n}, want ${d.count}`); }
      }
      if (pass) why.push(show(once));
    } catch (e) {
      pass = false;
      why.push(String(e));
    }
    out.push({ group: f.group, name: f.name, pass, detail: why.join(" · ") });
  }
}

// ---- paste and drop ----------------------------------------------------------------------------------------------

const PASTES: { name: string; html: string; text?: string; has?: string[]; hasNot?: string[] }[] = [
  {
    name: "Word HTML keeps headings, bold and lists only",
    html:
      '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{color:red}</style></head><body>' +
      '<h2 style="mso-margin-top-alt:auto">Word title</h2><p class="MsoNormal" style="font-family:Calibri"><b>Bold</b> body<o:p></o:p></p>' +
      "<ul><li>one</li><li>two</li></ul></body></html>",
    has: ["## Word title", "**Bold** body", "- one"],
    hasNot: ["MsoNormal", "Calibri", "color:red", "<o:p>"],
  },
  { name: "script tag never runs and never lands", html: '<p>safe</p><script>window.__lumenPwned = 1</script>', has: ["safe"], hasNot: ["script", "__lumenPwned"] },
  { name: "iframe dropped", html: '<p>before</p><iframe src="https://example.com"></iframe><p>after</p>', has: ["before", "after"], hasNot: ["iframe"] },
  { name: "event attributes dropped", html: '<p onclick="window.__lumenPwned=1">clicky</p><img src="x" onerror="window.__lumenPwned=1">', has: ["clicky"], hasNot: ["onclick", "onerror"] },
  { name: "data: image dropped", html: '<p>pic:<img src="data:image/png;base64,AAAA" alt="dot"></p>', hasNot: ["data:", "!["] },
  { name: "http image becomes a link", html: '<p><img src="https://example.com/a.png" alt="A picture"></p>', has: ["[A picture](https://example.com/a.png)"], hasNot: ["!["] },
  { name: "javascript: link keeps its text", html: '<p><a href="javascript:alert(1)">bad link</a> and <a href="https://ok.example/">good</a></p>', has: ["bad link", "[good](https://ok.example/)"], hasNot: ["javascript:"] },
  { name: "Markdown text paste with an image and a bad link", html: "", text: "![i](https://example.com/i.png) [x](javascript:void(0))", has: ["[i](https://example.com/i.png)", "x"], hasNot: ["javascript:", "!["] },
  { name: "Khmer text paste keeps U+200B and the full stop", html: "", text: "ខ្មែរ\u200Bភាសា។", has: ["ខ្មែរ\u200Bភាសា។"] },
];

function paste(dom: HTMLElement, html: string, text: string) {
  const dt = new DataTransfer();
  if (html) dt.setData("text/html", html);
  dt.setData("text/plain", text);
  const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
  dom.dispatchEvent(ev);
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function pasteFixtures({ h, d, root }: Ctx, out: Result[]) {
  const w = window as unknown as { __lumenPwned?: number };
  for (const p of PASTES) {
    let pass = true;
    const why: string[] = [];
    try {
      w.__lumenPwned = undefined;
      // Paste into an empty page (pasting into the middle of a paragraph merges the first block, as in any editor).
      h.setMarkdown("");
      d.select(0, 0);
      d.dom.focus();
      paste(d.dom, p.html, p.text ?? p.html.replace(/<[^>]+>/g, ""));
      await tick(50);
      const md = h.getMarkdown();
      for (const s of p.has ?? []) if (!md.includes(s)) { pass = false; why.push(`missing ${show(s)}`); }
      for (const s of p.hasNot ?? []) if (md.includes(s)) { pass = false; why.push(`has ${show(s)}`); }
      const bad = d.dom.querySelector("script, style, iframe, img, object, embed, [onclick], [onerror], [onload]");
      if (bad) { pass = false; why.push(`DOM has <${bad.tagName.toLowerCase()}>`); }
      if (w.__lumenPwned) { pass = false; why.push("injected code ran"); }
      why.push(show(md));
    } catch (e) {
      pass = false;
      why.push(String(e));
    }
    out.push({ group: "paste", name: p.name, pass, detail: why.join(" · ") });
  }

  // Dropped files neither navigate nor enter the page.
  try {
    h.setMarkdown("drop here\n");
    const before = h.getMarkdown();
    const dt = new DataTransfer();
    dt.items.add(new File(["hello"], "notes.txt", { type: "text/plain" }));
    const ev = new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    d.dom.dispatchEvent(ev);
    await tick(20);
    const pass = ev.defaultPrevented && h.getMarkdown() === before;
    out.push({ group: "paste", name: "dropped file does not navigate or insert", pass, detail: `defaultPrevented ${ev.defaultPrevented}` });
  } catch (e) {
    out.push({ group: "paste", name: "dropped file does not navigate or insert", pass: false, detail: String(e) });
  }

  // Links open only with Ctrl/Cmd, in a new tab, with rel set.
  try {
    h.setMarkdown("[site](https://example.com/)\n");
    const a = root.querySelector<HTMLAnchorElement>(".lumen-page-doc a");
    const rel = a?.getAttribute("rel") ?? "";
    const target = a?.getAttribute("target") ?? "";
    const opened: string[] = [];
    const realOpen = window.open;
    window.open = ((url?: string | URL) => {
      opened.push(String(url));
      return null;
    }) as typeof window.open;
    const plain = new MouseEvent("click", { bubbles: true, cancelable: true });
    a?.dispatchEvent(plain);
    const mod = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
    a?.dispatchEvent(mod);
    window.open = realOpen;
    const pass =
      !!a && rel === "noopener noreferrer nofollow" && target === "_blank" && plain.defaultPrevented && opened.length === 1;
    out.push({ group: "links", name: "plain click does nothing, Ctrl/Cmd click opens a new tab", pass, detail: `rel=${rel} target=${target} opened=${opened.length}` });
  } catch (e) {
    out.push({ group: "links", name: "plain click does nothing, Ctrl/Cmd click opens a new tab", pass: false, detail: String(e) });
  }
}

// ---- lock, preview and suggestion ---------------------------------------------------------------------------------

const proposal = (over: Partial<PageProposalDto>): PageProposalDto => ({
  id: "p1",
  pageId: "check",
  groupId: "g1",
  turnId: null,
  messageId: null,
  kind: "EDIT",
  op: "IMPROVE",
  tone: null,
  instruction: null,
  anchor: { kind: "END" },
  part: null,
  sectionId: null,
  text: "",
  title: null,
  join: "BLOCK",
  autoAccept: false,
  status: "PENDING",
  warnings: [],
  model: null,
  createdAt: new Date().toISOString(),
  resolvedAt: null,
  ...over,
});

async function aiFixtures({ h, d, root }: Ctx, out: Result[], label: string) {
  const add = (name: string, pass: boolean, detail: string) => out.push({ group: "ai", name, pass, detail });
  try {
    h.setMarkdown("Alpha one.\n\nBravo two.\n\nCharlie three.\n");
    const started = h.job.start({ kind: "RANGE", quote: "Bravo two.", prefix: "Alpha one.\n", suffix: "\nCharlie", inline: false }, label);
    await tick();
    const labelShown = root.querySelector(".lumen-ai-preview-label")?.textContent === label;
    add("job locks a range and shows the label", started && labelShown, `started ${started} · label ${labelShown}`);

    const text = d.plainText();
    const inside = text.indexOf("Bravo") + 2;
    const refused = !d.insertTextAt(inside, "X");
    add("typing inside the locked range does nothing", refused && h.getMarkdown().includes("Bravo two."), show(h.getMarkdown()));

    const elsewhere = d.insertTextAt(text.indexOf("Charlie"), "Z");
    add("typing elsewhere still works", elsewhere && h.getMarkdown().includes("ZCharlie"), show(h.getMarkdown()));

    const undoBefore = h.getMarkdown();
    h.job.draft("Streaming text one");
    const body = () => root.querySelector(".lumen-ai-preview-body")?.textContent ?? "";
    const drafted = body() === "Streaming text one" && h.getMarkdown() === undoBefore;
    add("preview draft changes no document text", drafted, show(body()));

    // A composition elsewhere: preview updates wait for it.
    d.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    const composing = h.isComposing();
    h.job.draft("Held while composing");
    const held = body() === "Streaming text one";
    d.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await tick(80);
    const landed = body() === "Held while composing";
    add("no preview update lands during a composition", composing && held && landed, `composing ${composing} · held ${held} · landed after ${landed}`);

    h.job.clear();
    await tick();
    add("clearing the job removes the preview and the lock", !root.querySelector(".lumen-ai-preview, .lumen-ai-locked") && d.insertTextAt(d.plainText().indexOf("Bravo") + 1, "Y"), show(h.getMarkdown()));
  } catch (e) {
    add("job", false, String(e));
  }

  try {
    h.setMarkdown("Intro text.\n\nThe old sentence is here.\n\nOutro.\n");
    const p = proposal({ anchor: { kind: "RANGE", quote: "The old sentence is here.", prefix: "Intro text.\n", suffix: "\nOutro.", inline: false }, text: "The **new** sentence." });
    const placed = h.proposals.show(p);
    await tick();
    const struck = !!root.querySelector(".lumen-ai-old");
    // Stage 3: the new text is rendered (<ins>, with the page schema), the old text is a <del>.
    const shown = root.querySelector(".lumen-ai-new ins")?.textContent === "The new sentence." && !!root.querySelector(".lumen-ai-new ins strong") && !!root.querySelector("del.lumen-ai-old");
    add("suggestion shows old text struck through and the new text", placed === "PLACED" && struck && shown, `${placed} · struck ${struck} · shown ${shown}`);
    const accepted = h.proposals.accept("p1");
    const after = h.getMarkdown();
    add("accept replaces the range", accepted && after === "Intro text.\n\nThe **new** sentence.\n\nOutro.\n", show(after));
    const undone = d.undo();
    add("one undo step restores the old text", undone && h.getMarkdown() === "Intro text.\n\nThe old sentence is here.\n\nOutro.\n", show(h.getMarkdown()));

    const stale = h.proposals.show(proposal({ id: "p2", anchor: { kind: "RANGE", quote: "not in the page", prefix: "", suffix: "", inline: true }, text: "x" }));
    add("an anchor that is not found is STALE", stale === "STALE", stale);

    h.setMarkdown("Same.\n\nSame.\n");
    const twice = h.proposals.show(proposal({ id: "p3", anchor: { kind: "RANGE", quote: "Same.", prefix: "", suffix: "", inline: true }, text: "x" }));
    add("an anchor found twice is STALE", twice === "STALE", twice);

    h.setMarkdown("Write *here* please.\n");
    h.proposals.show(proposal({ id: "p4", anchor: { kind: "RANGE", quote: "here", prefix: "Write ", suffix: " please.", inline: true }, text: "**there**", join: "INLINE" }));
    const inl = h.proposals.accept("p4");
    add("inline suggestion replaces inside the paragraph", inl && h.getMarkdown() === "Write **there** please.\n", show(h.getMarkdown()));

    h.setMarkdown("## One\n\nBody.\n");
    h.proposals.show(proposal({ id: "p5", anchor: { kind: "END" }, text: "## Two\n\nMore body.", kind: "SECTION" }));
    const end = h.proposals.accept("p5");
    add("END suggestion appends a section", end && h.getMarkdown() === "## One\n\nBody.\n\n## Two\n\nMore body.\n", show(h.getMarkdown()));
  } catch (e) {
    add("proposals", false, String(e));
  }

  // Stage 3: several suggestions at once, edits next to one, parts.
  try {
    const range = (quote: string, prefix: string, suffix: string, inline = false) => ({ kind: "RANGE" as const, quote, prefix, suffix, inline });
    h.setMarkdown("A one.\n\nB two.\n\nC three.\n");
    const r1 = h.proposals.show(proposal({ id: "m1", anchor: range("A one.", "", "\nB two."), text: "A new." }));
    const r3 = h.proposals.show(proposal({ id: "m3", anchor: range("C three.", "B two.\n", ""), text: "C new." }));
    const clash = h.proposals.show(proposal({ id: "m9", anchor: range("C three.", "B two.\n", ""), text: "C again." }));
    await tick();
    add("two suggestions show at once; a third on the same text is STALE", r1 === "PLACED" && r3 === "PLACED" && clash === "STALE" && root.querySelectorAll("[data-proposal]").length === 2 && h.proposals.order().join() === "m1,m3", `${r1} ${r3} ${clash} ${h.proposals.order().join()}`);
    const a3 = h.proposals.accept("m3");
    const a1 = h.proposals.accept("m1");
    add("each accept applies to the current text", a3 && a1 && h.getMarkdown() === "A new.\n\nB two.\n\nC new.\n", show(h.getMarkdown()));

    h.setMarkdown("A one.\n\nB two.\n\nC three.\n");
    h.proposals.show(proposal({ id: "n1", anchor: range("B two.", "A one.\n", "\nC three."), text: "B new." }));
    const t = d.plainText();
    const before = d.insertTextAt(t.indexOf("A one.") + "A one".length, "X") && d.insertTextAt(d.plainText().indexOf("B two."), "Edited ");
    const after = d.insertTextAt(d.plainText().indexOf("C three."), "Also ");
    const inside = !d.insertTextAt(d.plainText().indexOf("B two.") + 2, "X");
    const acc = h.proposals.accept("n1");
    add("edits next to a pending suggestion stay; inside it is locked; accept keeps the nearby edits", before && after && inside && acc && h.getMarkdown() === "A oneX.\n\nEdited B new.\n\nAlso C three.\n", show(h.getMarkdown()));

    h.setMarkdown("A one.\n\nB two.\n\nC three.\n");
    h.proposals.show(proposal({ id: "n2", anchor: range("B two.", "A one.\n", "\nC three."), text: "B new." }));
    d.deleteRange(0, d.plainText().indexOf("B two."));
    const tail = d.plainText().indexOf("B two.") + "B two.".length;
    d.deleteRange(tail, d.plainText().length);
    const acc2 = h.proposals.accept("n2");
    add("deleting the text around a pending suggestion keeps it in place", acc2 && h.getMarkdown() === "B new.\n", show(h.getMarkdown()));

    h.setMarkdown("## Head\n\nFirst paragraph has some words in it here ok.\n\nSecond paragraph has some words in it here ok.\n\n```\ncode\n```\n\nThird paragraph has some words in it here ok.\n");
    d.select(0, d.plainText().length);
    const parts = h.sectionParts("selection", { EN: 120, KM: 60 });
    const ok = parts.ok && parts.parts.length === 2 && parts.skipped === 2 && !parts.inline && parts.parts.every((x) => x.anchor.kind === "RANGE" && !x.anchor.inline) && parts.parts[0].markdown.includes("Second") && !parts.parts[0].markdown.includes("Head");
    add("parts: whole blocks up to the cap; headings and code are skipped and end a part", ok, JSON.stringify(parts.ok ? parts.parts.map((x) => x.markdown.slice(0, 20)) : parts));
    const big = h.sectionParts("selection", { EN: 20, KM: 10 });
    add("parts: one block over the cap is refused", !big.ok && big.reason === "tooBig", JSON.stringify(big));
    const sec = h.sectionParts(0, { EN: 2000, KM: 1000 });
    add("parts of a section leave its heading out", sec.ok && sec.parts.length === 2 && !sec.parts[0].markdown.includes("Head"), JSON.stringify(sec.ok ? sec.parts.length : sec));

    h.setMarkdown("Alpha beta gamma delta.\n");
    d.select(7, 13);
    const w = h.sectionParts("selection", { EN: 2000, KM: 1000 });
    add("a partial selection is widened to whole words and is one INLINE part", w.ok && w.inline && w.parts[0].text === "beta gamma" && h.getSelection().text === "beta gamma", JSON.stringify(w.ok ? w.parts[0].text : w));
  } catch (e) {
    add("stage 3 suggestions and parts", false, String(e));
  }

  try {
    h.setMarkdown("Intro.\n\n## First\n\nText.\n\n```\n## not a section\n```\n\n## Second\n\n- ## nested heading\n");
    const s = h.sections();
    const want = JSON.stringify([{ index: 0, title: "" }, { index: 1, title: "First" }, { index: 2, title: "Second" }]);
    add("sections: text before the first ## is section 0; fenced and nested headings do not count", JSON.stringify(s) === want, JSON.stringify(s));

    h.setMarkdown("Alpha beta gamma delta.\n");
    d.select(6, 16);
    const sel = h.getSelection();
    const ok = sel.anchor.kind === "RANGE" && sel.anchor.quote === "beta gamma" && sel.anchor.prefix === "Alpha " && sel.anchor.suffix === " delta.\n".trimEnd() && sel.text === "beta gamma";
    add("selection anchor: quote, prefix, suffix", ok, JSON.stringify(sel.anchor));

    h.setMarkdown("one two three\n\nខ្ញុំស្រលាញ់ភាសាខ្មែរ\n");
    const wc = h.wordCount();
    add("word count counts Khmer words without spaces", wc >= 5, String(wc));
  } catch (e) {
    add("selection and sections", false, String(e));
  }
}

// ---- size --------------------------------------------------------------------------------------------------------

export function bigDocument(targetBytes = 256 * 1024): string {
  const block = [
    "## Section heading number {n}",
    "",
    "Solar power turns sunlight into electricity with *photovoltaic* cells. In **{n}** places it costs less than coal, and [prices](https://example.com/{n}) keep falling.",
    "",
    "- first point about panels",
    "- second point about storage",
    "  - a nested detail",
    "",
    "| Year | Cost |",
    "| ---- | ---: |",
    "| 20{n} | 1{n} |",
    "",
    "```js",
    "const output = panels * hours; // {n}",
    "```",
    "",
    "ថាមពលព្រះអាទិត្យ គឺជាថាមពលស្អាត។ **ខ្មែរ** {n}",
    "",
  ].join("\n");
  const enc = new TextEncoder();
  let out = "";
  let n = 0;
  while (enc.encode(out).length < targetBytes) out += block.replaceAll("{n}", String(++n)) + "\n";
  return out;
}

function timingFixtures({ h, d }: Ctx, out: Result[]): Timings {
  const md = bigDocument();
  const bytes = new TextEncoder().encode(md).length;
  // Warm the code paths once, then measure.
  h.setMarkdown(md);
  h.getMarkdown();
  d.timeParse(md);
  const parseMs = Math.round(d.timeParse(md));
  const t0 = performance.now();
  h.setMarkdown(md);
  const t1 = performance.now();
  const once = h.getMarkdown();
  const t2 = performance.now();
  const loadMs = Math.round(t1 - t0);
  const serialiseMs = Math.round(t2 - t1);
  // Loading is a one-off, so parsing gets 450 ms (manager, 2026-12-02); the parser alone takes ~260 ms on this page.
  out.push({ group: "size", name: `256 KB parse under 450 ms (${bytes} bytes)`, pass: parseMs < 450, detail: `${parseMs} ms` });
  out.push({ group: "size", name: "256 KB serialise under 300 ms", pass: serialiseMs < 300, detail: `${serialiseMs} ms` });
  out.push({ group: "size", name: "256 KB load into the editor (parse + draw), for the record", pass: true, detail: `${loadMs} ms` });
  h.setMarkdown(once);
  out.push({ group: "size", name: "256 KB idempotent", pass: h.getMarkdown() === once, detail: `${once.length} chars` });

  // Typing never serialises: a keystroke-sized change on the big page must stay fast.
  let changes = 0;
  const off = h.onChange(() => changes++);
  const t3 = performance.now();
  h.insertAtCursor("x");
  const t4 = performance.now();
  off();
  out.push({ group: "size", name: "one edit on the 256 KB page is fast and notifies once", pass: changes === 1 && t4 - t3 < 50, detail: `${Math.round(t4 - t3)} ms · ${changes} change` });
  return { parseMs, serialiseMs, loadMs, bytes };
}

// ---- links: every path into the document (QA finding, stage 3) -------------------------------------------------------

/** Hostile link targets: each must end up as plain text on every path, and no <a> in the editor may carry it. */
const BAD_HREFS = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "javascript&#58;alert(1)",
  "&#x6A;avascript:alert(1)",
  "jav&#x09;ascript:alert(1)",
  "vbscript:msgbox(1)",
  "data:text/html,<b>x</b>",
  "file:///etc/passwd",
  "//evil.example/x",
];
const BAD_TEXT = /javascript|vbscript|data:text|file:|evil\.example/i;
const SAFE_A = /^(https?:|mailto:)/i;

function unsafeAnchors(dom: HTMLElement) {
  return Array.from(dom.querySelectorAll("a")).filter((a) => !SAFE_A.test((a.getAttribute("href") ?? "").trim())).map((a) => a.outerHTML.slice(0, 80));
}

async function linkFixtures({ h, d }: Ctx, out: Result[]) {
  const check = (path: string, href: string, run: () => void | Promise<void>) => async () => {
    let pass = true;
    const why: string[] = [];
    try {
      await run();
      await tick(20);
      const md = h.getMarkdown();
      const bad = unsafeAnchors(d.dom);
      if (bad.length) { pass = false; why.push(`live <a>: ${bad.join(" ")}`); }
      if (BAD_TEXT.test(md.replace(/\[click\]|click/g, "")) && /\]\(/.test(md)) { pass = false; why.push("unsafe link kept in Markdown"); }
      why.push(show(md));
    } catch (e) {
      pass = false;
      why.push(String(e));
    }
    out.push({ group: "links", name: `${path}: ${href}`, pass, detail: why.join(" · ") });
  };
  for (const href of BAD_HREFS) {
    const md = `[click](${href})`;
    await check("setMarkdown", href, () => h.setMarkdown(`${md}\n`))();
    await check("setMarkdown reference", href, () => h.setMarkdown(`[click][r]\n\n[r]: ${href}\n`))();
    await check("insertAtCursor", href, () => {
      h.setMarkdown("Start.\n");
      d.select(6, 6);
      h.insertAtCursor(md);
    })();
    await check("insertSection", href, () => {
      h.setMarkdown("Intro.\n");
      h.insertSection(`## Part\n\n${md}`, []);
    })();
    await check("accepted proposal", href, () => {
      h.setMarkdown("Intro.\n");
      h.proposals.show(proposal({ id: "lk", anchor: { kind: "END" }, text: md, kind: "SECTION" }));
      h.proposals.accept("lk");
    })();
    await check("paste Markdown text", href, async () => {
      h.setMarkdown("");
      d.select(0, 0);
      d.dom.focus();
      paste(d.dom, "", md);
    })();
    await check("paste HTML", href, async () => {
      h.setMarkdown("");
      d.select(0, 0);
      d.dom.focus();
      paste(d.dom, `<p><a href="${href.replace(/"/g, "&quot;")}">click</a></p>`, "click");
    })();
    await check("raw link mark", href, () => {
      h.setMarkdown("click here\n");
      d.addLinkMark(0, 5, href.replace(/&#58;/g, ":").replace(/&#x6A;/g, "j").replace(/&#x09;/g, "\t"));
    })();
    await check("toolbar link", href, () => {
      h.setMarkdown("click here\n");
      d.select(0, 5);
      h.tools.setLink(href);
    })();
  }
  await check("autolink", "<javascript:alert(1)>", () => h.setMarkdown("<javascript:alert(1)>\n"))();
  // The safe kinds still work on the same paths.
  h.setMarkdown("Intro.\n");
  h.insertAtCursor("[ok](https://ok.example/) [m](mailto:a@b.c)");
  const kept = d.dom.querySelectorAll('a[href="https://ok.example/"], a[href="mailto:a@b.c"]').length;
  out.push({ group: "links", name: "https and mailto links stay live", pass: kept === 2, detail: `${kept} of 2 · ${show(h.getMarkdown())}` });
}

export async function runAll(h: PageEditorHandle, d: PageEditorDebug, root: HTMLElement, label: string) {
  const out: Result[] = [];
  const ctx = { h, d, root };
  await markdownFixtures(ctx, out);
  khmerClosingFixture(ctx, out);
  await pasteFixtures(ctx, out);
  await linkFixtures(ctx, out);
  await aiFixtures(ctx, out, label);
  const timings = timingFixtures(ctx, out);
  return { results: out, timings };
}
