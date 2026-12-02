"""Khmer digits (០–៩): one table for every place that reads numbers (router, calculator)."""

from __future__ import annotations

import re

KHMER_TO_ASCII = str.maketrans("០១២៣៤៥៦៧៨៩", "0123456789")
ASCII_TO_KHMER = str.maketrans("0123456789", "០១២៣៤៥៦៧៨៩")
KHMER_DIGIT = re.compile(r"[០-៩]")
KHMER = re.compile(r"[ក-៿᧠-᧿]")  # Khmer letters, signs and digits


def to_ascii(text: str) -> str:
    return text.translate(KHMER_TO_ASCII)


def has_khmer(text: str) -> bool:
    return bool(KHMER.search(text or ""))
