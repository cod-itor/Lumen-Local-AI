"""Reasoning removal (HARNESS.md §8.1, F1) — batch and streaming.

Rules (the browser's clientGuard.ts mirrors them; "code" is defined below):
1. A reasoning block (`<think>…</think>` and the other pairs below) is removed, opening tag through closing tag,
   when its opening tag is outside code and counts. A special-token opener (`<|channel>thought`,
   `<|begin_of_thought|>`) counts anywhere. A word-style opener (`<think>`, `<thinking>`, `<reasoning>`,
   `<thought>`, `[THINK]`) counts only at the start of the text or of a line, with only spaces/tabs before it on
   that line (judged on the text kept so far, so a block right after a removed block also counts). An opening tag
   that counts but has no closing tag hides the rest of the text (the reasoning was cut off).
2. A closing tag with no opening tag (the runtime's template opened the reasoning) drops everything before the last
   such tag that counts. It must be outside code. A special-token closer (`<channel|>`, `<|end_of_thought|>`)
   counts wherever it stands. A word-style closer (`</think>`, `</thinking>`, `</reasoning>`, `</thought>`,
   `[/THINK]`) counts only when followed by optional spaces/tabs and then a line break or the end of the text.
3. Answer wrappers (`<answer>`, `<final>`, `<response>`, `<output>`, `<solution>`, `<final_answer>`, any case, and
   `<|begin_of_solution|>…<|end_of_solution|>`) are removed only when they wrap the whole text: the opening tag is
   the first thing (blank lines and at most 3 spaces before it; a tab or 4 spaces is an indented code block) and the
   closing tag it pairs with is the last thing (only whitespace after it). Tags pair like brackets, per tag name,
   counting only tags outside code: the opening tag pairs with the first closing tag of its name that brings the
   depth back to zero. If that one is not the last thing, nothing is removed ("<answer>A</answer> and
   <answer>B</answer>" stays). Repeated inward for nested wrappers.
4. A leading "Answer:" / "Assistant:" label is removed.
5. Rules 1–4 run again until the text stops changing (at most 16 passes), so stripping a stripped text changes
   nothing ("<output> </think></output>" → " </think>" → "").

"Code" is exactly what `markdown_policy.code_ranges` finds (the same rule as the link policy): a fenced block whose
opening line starts with at most 3 spaces and ``` or ~~~ (3 or more), closed by a line with the same fence or
running to the end of the text, and an inline span: a backtick run closed by a run of the same length on the same
line, at most 2000 characters. Indented code blocks and fences inside blockquotes (`> ```) or deeper list items are
NOT code here.

Known limits (kept on purpose): a word-style closer at the end of a line of prose ("the reasoning ends with
</think>⏎…") and a special-token closer mentioned in a sentence still drop the text before them.
"""

from __future__ import annotations

import bisect
import re

from app.guard.markdown_policy import code_ranges

# Reasoning blocks of the model families people run locally. The first two are what Qwen/DeepSeek and Gemma 4 use;
# the others appear with other fine-tunes and runtimes, and an unknown model must not show its reasoning either.
_PAIRS = (
    ("<think>", "</think>"),
    ("<|channel>thought", "<channel|>"),
    ("<thinking>", "</thinking>"),
    ("<reasoning>", "</reasoning>"),
    ("<thought>", "</thought>"),
    ("[THINK]", "[/THINK]"),
    ("<|begin_of_thought|>", "<|end_of_thought|>"),
)
_CLOSER_OF = dict(_PAIRS)
_SPECIAL_OPENERS = frozenset({"<|channel>thought", "<|begin_of_thought|>"})  # special tokens: count anywhere
_SPECIAL_CLOSERS = frozenset({"<channel|>", "<|end_of_thought|>"})
_OPENERS = re.compile("|".join(re.escape(s) for s, _ in _PAIRS))
_AFTER_CLOSE = re.compile(r"[ \t]*(?:\r?\n|\Z)")  # what must follow an orphan word-style closing tag
# Tags some models put around the answer itself: the tags go, the answer stays (only as a pair around everything).
_WRAP_TAG = re.compile(
    r"<(/?)(answer|final_answer|final|response|output|solution)>|<\|(begin|end)_of_solution\|>", re.IGNORECASE
)
_LEAD = re.compile(r"(?:[ \t]*+\r?\n)*+ {0,3}")  # blank lines, then at most 3 spaces of indentation
_TRAIL = re.compile(r"\s*+")
_LABEL = re.compile(r"^\s*(Assistant|ANSWER|Answer)\s*:\s*")
_MAX_PASSES = 16


class _Code:
    """Is a position inside code? Binary search over the code ranges of one text."""

    def __init__(self, text: str) -> None:
        self.ranges = code_ranges(text)
        self.starts = [a for a, _ in self.ranges]

    def __contains__(self, pos: int) -> bool:
        k = bisect.bisect_right(self.starts, pos) - 1
        return k >= 0 and pos < self.ranges[k][1]


def _line_start_after(at_start: bool, seg: str) -> bool:
    """After appending `seg` to text that was (or was not) at a line start: is it at a line start now? A line start
    is the start of the text or a line break followed only by spaces/tabs."""
    if not seg:
        return at_start
    k = seg.rfind("\n")
    blank_tail = not seg[k + 1 :].strip(" \t")
    return blank_tail if k != -1 else at_start and blank_tail


def _remove_blocks(text: str) -> str:
    """Rule 1, all pairs in one left-to-right scan."""
    m = _OPENERS.search(text)
    if m is None:
        return text
    code = _Code(text)
    out: list[str] = []
    pos = 0  # text[pos:] not yet decided
    seen, at_start = 0, True  # the kept text up to `seen` is at a line start (or not)
    while m is not None:
        i, opener = m.start(), m.group(0)
        at_start = _line_start_after(at_start, text[seen:i])
        seen = i
        if i in code or (opener not in _SPECIAL_OPENERS and not at_start):
            m = _OPENERS.search(text, i + 1)  # shown as code, or a tag mentioned in a sentence: not reasoning
            continue
        out.append(text[pos:i])
        j = text.find(_CLOSER_OF[opener], m.end())
        if j == -1:
            return "".join(out)  # cut-off reasoning: nothing after it is the answer
        pos = seen = j + len(_CLOSER_OF[opener])  # the removed block does not change the kept text's line state
        m = _OPENERS.search(text, pos)
    out.append(text[pos:])
    return "".join(out)


def _drop_before_orphan(text: str, end: str) -> str:
    """Rule 2 for one closing tag: cut at the last one that looks like leaked reasoning."""
    if end not in text:
        return text
    code = _Code(text)
    cut = -1
    pos = 0
    while (j := text.find(end, pos)) != -1:
        k = j + len(end)
        if j not in code and (end in _SPECIAL_CLOSERS or _AFTER_CLOSE.match(text, k)):
            cut = k
        pos = k
    return text if cut == -1 else text[cut:]


def _unwrap(text: str) -> str:
    """Rule 3: pair the wrapper tags outside code once, then walk inward with two offsets (linear)."""
    code = _Code(text)
    stacks: dict[str, list[re.Match[str]]] = {}
    pairs: dict[int, re.Match[str]] = {}  # opening tag start → the closing tag it pairs with
    for m in _WRAP_TAG.finditer(text):
        if m.start() in code:
            continue
        name = m.group(2).lower() if m.group(2) else "|solution|"
        closing = bool(m.group(1)) if m.group(2) else m.group(3) == "end"
        stack = stacks.setdefault(name, [])
        if not closing:
            stack.append(m)
        elif stack:
            pairs[stack.pop().start()] = m
        # a closing tag with no opening tag pairs with nothing
    a, b = 0, len(text)
    while True:
        lead = _LEAD.match(text, a, b)
        start = lead.end() if lead else a
        close = pairs.get(start)
        if close is None or close.end() > b or _TRAIL.match(text, close.end(), b).end() != b:
            return text[a:b]
        opener = _WRAP_TAG.match(text, start)
        a, b = opener.end() if opener else start, close.start()


def _once(text: str) -> str:
    text = _remove_blocks(text)
    for _start, end in _PAIRS:
        text = _drop_before_orphan(text, end)
    if "<" in text:
        text = _unwrap(text)
    return _LABEL.sub("", text, count=1)


def strip_reasoning(text: str) -> str:
    """Rules 1–5: the text the reader gets, from the model's raw output."""
    for _ in range(_MAX_PASSES):
        new = _once(text)
        if new == text:
            break
        text = new
    return text


_OPEN_FIRST = re.compile("[" + re.escape("".join(sorted({s[0] for s, _ in _PAIRS}))) + "]")
_LONGEST_OPEN = max(len(s) for s, _ in _PAIRS)


class StreamReasoningFilter:
    """Feeds raw chunks, returns the text to show while streaming (holds back a possible partial tag).

    Applies rule 1 only, with the same opening-tag positions (special tokens anywhere, word-style tags at a line start
    of the shown text), and does NOT know about code. What it shows is a preview: the HOST runtime sends the raw text
    to finalize, where `strip_reasoning` (rules 1–5, with code) decides the saved answer. `raw_index` maps a position
    in the shown text back to the raw text, so a cut made on the shown text (a stop string, the length limit) cuts
    the raw text at the same character. Works on the unprocessed remainder with an index (no re-slicing per
    character), so it stays linear in the length of the text even with many `<` or `[` (Markdown links, citations).

    Known limit (kept on purpose): a few things still read the preview, not the final text. A Stopped HOST answer
    (finishReason ABORTED) is saved by the backend from the streamed tokens, and the runtime's backup stop-string
    check, the clientGuard stop patterns, the loop watcher and the maxOutputChars cut run on the preview. So after a
    word-style reasoning tag at a line start inside a fenced block (hidden here, kept by finalize), the hidden text
    is not checked or counted there: a stop string inside it does not cut the answer
    (test_reasoning.py::test_stop_string_hidden_by_the_preview_is_not_cut pins this).
    """

    def __init__(self) -> None:
        self.buf = ""  # received but not yet decided
        self.end: str | None = None  # closing tag we are waiting for while inside reasoning
        self.at_line_start = True  # the shown text so far ends at a line start
        self.consumed = 0  # raw characters before `buf`
        self.shown = 0  # characters returned so far
        self._vis: list[int] = []  # start of each shown run, in the shown text ...
        self._raw: list[int] = []  # ... and in the raw text (a new run starts after each hidden block)
        self._raw_end = -1  # raw position right after the last shown character

    def feed(self, chunk: str) -> str:
        self.buf += chunk
        return self._step(final=False)

    def finish(self) -> str:
        return self._step(final=True)

    def raw_index(self, shown_pos: int) -> int:
        """Raw position of the shown character at `shown_pos` (0 ≤ shown_pos ≤ shown)."""
        k = bisect.bisect_right(self._vis, shown_pos) - 1
        return 0 if k < 0 else self._raw[k] + (shown_pos - self._vis[k])

    def _show(self, out: list[str], seg: str, at: int) -> None:
        if not seg:
            return
        raw_at = self.consumed + at
        if raw_at != self._raw_end:
            self._vis.append(self.shown)
            self._raw.append(raw_at)
        self.shown += len(seg)
        self._raw_end = raw_at + len(seg)
        self.at_line_start = _line_start_after(self.at_line_start, seg)
        out.append(seg)

    def _counts(self, opener: str) -> bool:
        return opener in _SPECIAL_OPENERS or self.at_line_start

    def _step(self, final: bool) -> str:
        buf, n, pos = self.buf, len(self.buf), 0
        out: list[str] = []
        while pos < n:
            if self.end is not None:
                j = buf.find(self.end, pos)
                if j == -1:
                    keep = len(self.end) - 1  # the closing tag may be split across chunks
                    pos = n if final else max(pos, n - keep)
                    break
                pos, self.end = j + len(self.end), None
                continue
            m = _OPEN_FIRST.search(buf, pos)
            if m is None:
                self._show(out, buf[pos:], pos)
                pos = n
                break
            i = m.start()
            self._show(out, buf[pos:i], pos)
            pos = i
            hit = next(((s, e) for s, e in _PAIRS if buf.startswith(s, i) and self._counts(s)), None)
            if hit:
                pos, self.end = i + len(hit[0]), hit[1]
                continue
            partial = n - i < _LONGEST_OPEN and any(s.startswith(buf[i:]) and self._counts(s) for s, _ in _PAIRS)
            if partial and not final:
                break  # possible partial opening tag at the end: wait for more
            self._show(out, buf[i], i)
            pos = i + 1
        self.consumed += pos
        self.buf = buf[pos:]
        return "".join(out)
