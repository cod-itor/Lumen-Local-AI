import { plainForPrint, readableMessages, sourceLine, type ExportLabels } from "@/lib/chat-export";
import type { ChatDto, MessageDto } from "@/types/api";

const PRINT_CSS = `
@page { margin: 18mm 16mm; }
html { color: #111; background: #fff; }
body { font: 11.5pt/1.55 -apple-system, "Segoe UI", "Noto Sans", "Noto Sans Khmer", sans-serif; margin: 0; }
h1 { font-size: 17pt; margin: 0 0 2pt; }
.date { color: #555; font-size: 9.5pt; margin: 0 0 14pt; }
section { margin: 0 0 12pt; break-inside: auto; }
h2 { font-size: 10.5pt; color: #555; margin: 0 0 3pt; break-after: avoid; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
.you .text { font-weight: 600; }
h3 { font-size: 9.5pt; margin: 6pt 0 2pt; color: #333; }
ol { margin: 0; padding: 0; list-style: none; font-size: 9pt; color: #333; }
li { overflow-wrap: anywhere; }
`;

/**
 * Print a chat (the person saves it as PDF in the browser dialog). Only the conversation is printed: it is laid out in
 * a hidden frame of its own, so no sidebar, composer or button can appear. Every text is set with `textContent`;
 * nothing from the model is parsed as HTML.
 */
export function printChat(chat: Pick<ChatDto, "title">, path: MessageDto[], labels: ExportLabels, lang: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return;
  }
  doc.open();
  doc.close();
  doc.documentElement.lang = lang;
  doc.title = chat.title;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) => {
    const e = doc.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const style = el("style", PRINT_CSS);
  doc.head.appendChild(style);
  doc.body.appendChild(el("h1", chat.title));
  doc.body.appendChild(el("p", labels.exported.replace("{date}", new Date().toISOString().slice(0, 10)), "date"));
  for (const { msg, text, sources } of readableMessages(path)) {
    const user = msg.role === "USER";
    const sec = el("section", undefined, user ? "you" : "lumen");
    sec.appendChild(el("h2", user ? labels.you : msg.meta.model ? `${labels.lumen} (${msg.meta.model})` : labels.lumen));
    sec.appendChild(el("p", user ? text : plainForPrint(text), "text"));
    if (sources.length) {
      sec.appendChild(el("h3", labels.sources));
      const ol = el("ol");
      sources.forEach((s) => ol.appendChild(el("li", sourceLine(s, labels).replace(/<(https?:[^>]+)>/, "$1"))));
      sec.appendChild(ol);
    }
    doc.body.appendChild(sec);
  }
  let removed = false;
  const cleanUp = () => {
    if (removed) return;
    removed = true;
    frame.remove();
  };
  win.addEventListener("afterprint", () => window.setTimeout(cleanUp, 0));
  // A browser that never sends afterprint: the frame goes after a minute.
  window.setTimeout(cleanUp, 60_000);
  win.focus();
  win.print();
}
