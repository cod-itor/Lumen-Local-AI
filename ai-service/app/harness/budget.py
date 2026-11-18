"""Conservative token estimate (HARNESS.md §7.1); constants from rules/harness.yaml → tokenEstimate."""

from __future__ import annotations

import math
import re
from typing import Any

_KHMER_RANGES = ((0x1780, 0x17FF), (0x19E0, 0x19FF))
_NON_ASCII = re.compile(r"[^\x00-\x7f]")
_KHMER = re.compile(r"[\u1780-\u17ff\u19e0-\u19ff]+")


def is_khmer(ch: str) -> bool:
    cp = ord(ch)
    return any(lo <= cp <= hi for lo, hi in _KHMER_RANGES)


def est_tokens(text: str, harness: dict[str, Any], token_factor: float = 1.0, messages: int = 1) -> int:
    te = harness["tokenEstimate"]
    # Counted with regexes (C speed): a per-character Python loop made long documents freeze the service.
    non_ascii = _NON_ASCII.findall(text)
    khmer_chars = sum(len(m) for m in _KHMER.findall("".join(non_ascii))) if non_ascii else 0
    other_chars = len(non_ascii) - khmer_chars
    ascii_chars = len(text) - len(non_ascii)
    raw = (
        ascii_chars / te["asciiCharsPerToken"]
        + khmer_chars * te["khmerTokensPerChar"]
        + other_chars * te["otherTokensPerChar"]
    ) * token_factor
    return math.ceil(raw) + te["perMessageOverhead"] * messages
