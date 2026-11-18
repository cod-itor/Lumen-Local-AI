"""Reasoning removal (HARNESS.md §8.1, F1) — batch and streaming."""

from __future__ import annotations

import re

_PAIRS = (("<think>", "</think>"), ("<|channel>thought", "<channel|>"))
_LABEL = re.compile(r"^\s*(Assistant|ANSWER|Answer)\s*:\s*")


def strip_reasoning(text: str) -> str:
    for start, end in _PAIRS:
        while True:
            i = text.find(start)
            if i == -1:
                break
            j = text.find(end, i + len(start))
            text = text[:i] if j == -1 else text[:i] + text[j + len(end) :]
    return _LABEL.sub("", text, count=1)


class StreamReasoningFilter:
    """Feeds raw chunks, returns only visible text (holds back a possible partial tag).

    Works on the unprocessed remainder only. (It used to rescan everything received so far on every chunk, which is
    quadratic: seconds of CPU on the event loop for a long answer or a long hidden reasoning block.)
    """

    def __init__(self) -> None:
        self.buf = ""  # received but not yet decided
        self.end: str | None = None  # closing tag we are waiting for while inside reasoning

    def feed(self, chunk: str) -> str:
        self.buf += chunk
        return self._step(final=False)

    def finish(self) -> str:
        return self._step(final=True)

    def _step(self, final: bool) -> str:
        out: list[str] = []
        while self.buf:
            if self.end is not None:
                j = self.buf.find(self.end)
                if j == -1:
                    keep = len(self.end) - 1  # the closing tag may be split across chunks
                    self.buf = "" if final or not keep else self.buf[-keep:]
                    break
                self.buf, self.end = self.buf[j + len(self.end) :], None
                continue
            i = self.buf.find("<")
            if i == -1:
                out.append(self.buf)
                self.buf = ""
                break
            out.append(self.buf[:i])
            self.buf = self.buf[i:]
            hit = next(((s, e) for s, e in _PAIRS if self.buf.startswith(s)), None)
            if hit:
                self.buf, self.end = self.buf[len(hit[0]) :], hit[1]
                continue
            if not final and any(s.startswith(self.buf) for s, _ in _PAIRS):
                break  # possible partial opening tag at the end: wait for more
            out.append("<")
            self.buf = self.buf[1:]
        return "".join(out)
