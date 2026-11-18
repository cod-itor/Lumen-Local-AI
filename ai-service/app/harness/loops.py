"""Loop detector (HARNESS.md §8.4) and repeated-tail cleanup (F3)."""

from __future__ import annotations

from typing import Any


def _tail_period(window: str, cfg: dict[str, Any]) -> int | None:
    """The period P if the end of the window is a real loop: the same unit repeated back to back at least
    `maxRepeats` times. Returns None otherwise.

    Counting how often the tail occurs anywhere in the window (the old rule) also fired on ordinary answers whose
    lines merely end alike, such as three bullets ending "not mentioned in the document." or three table rows with
    the same last cell, and those answers were cut off after the first line.
    """
    n = len(window)
    for length in range(cfg["minRepeatLen"], cfg["maxRepeatLen"] + 1, cfg["repeatLenStep"]):
        need = length * cfg["maxRepeats"]
        if n < need:
            break
        tail = window[-length:]
        if not tail.strip():
            continue
        prev = window.rfind(tail, 0, n - 1)  # previous occurrence (may overlap the tail)
        if prev == -1:
            continue
        period = n - length - prev
        if n >= need + period and window[-need:] == window[-need - period : -period]:
            return period
    return None


def _same_line_loop(text: str, cfg: dict[str, Any]) -> bool:
    lines = [ln.strip() for ln in text.split("\n")]
    lines = [ln for ln in lines if ln]
    run, prev = 0, None
    for ln in lines:
        if len(ln) < cfg["sameLineMinChars"]:
            run, prev = 0, None
            continue
        run = run + 1 if ln == prev else 1
        prev = ln
        if run >= cfg["sameLineRepeats"]:
            return True
    return False


def detect_loop(text: str, cfg: dict[str, Any]) -> bool:
    window = text[-cfg["windowChars"] :]
    return _tail_period(window, cfg) is not None or _same_line_loop(window, cfg)


class LoopWatcher:
    """Streaming wrapper: checks every `checkEveryChars` new characters."""

    def __init__(self, cfg: dict[str, Any]) -> None:
        self.cfg = cfg
        self._last = 0

    def feed(self, text: str) -> bool:
        if len(text) - self._last < self.cfg["checkEveryChars"]:
            return False
        self._last = len(text)
        return detect_loop(text, self.cfg)


def cut_loop(text: str, cfg: dict[str, Any]) -> str:
    """Remove the repeated tail, keeping its first occurrence."""
    period = _tail_period(text[-cfg["windowChars"] :], cfg)
    if period is not None:
        i = len(text) - period - 1
        while i >= 0 and text[i] == text[i + period]:  # walk back to where the repetition starts
            i -= 1
        end = i + 1 + period
        while end < len(text) and text[end] in ".!?។៕…":  # keep the sentence end of the copy that stays
            end += 1
        return text[:end].rstrip()
    lines = text.split("\n")
    out: list[str] = []
    for ln in lines:
        s = ln.strip()
        if out and s and len(s) >= cfg["sameLineMinChars"] and s == out[-1].strip():
            continue
        out.append(ln)
    return "\n".join(out).rstrip()
