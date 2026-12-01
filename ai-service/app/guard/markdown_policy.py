"""Deterministic output policy (GUARDRAILS.md §7.1): images, HTML, link allowlist, length. Code spans stay untouched."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlsplit, urlunsplit

# Code that CommonMark really renders as code: a fenced block that starts on its own line (closed, or running to the
# end of the text) and an inline span whose closing backtick run has the same length as the opening one. Anything
# else ("see ``` then [x](//evil)") is ordinary text and goes through the policy.
_FENCE = re.compile(
    r"(^ {0,3}(`{3,}|~{3,})[^\n]*\n.*?(?:^ {0,3}\2[`~]*[ \t]*$|\Z)|(?<!`)(`+)(?!`)[^\n]{1,2000}?(?<!`)\3(?!`))",
    re.DOTALL | re.MULTILINE,
)
_LABEL = r"(?:[^\[\]\n]|\[[^\[\]\n]{0,200}\]){0,500}"  # link text, one level of nested brackets
_TARGET = r"\(([^()\n]{0,2048}(?:\([^()\n]{0,500}\)[^()\n]{0,500}){0,4})\)"  # (...) with balanced inner parentheses
_MD_IMAGE = re.compile(rf"!\[{_LABEL}\](?:{_TARGET}|\[[^\]\n]{{0,200}}\])")
_IMG_TAG = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_HTML_TAG = re.compile(r"</?[A-Za-z][A-Za-z0-9-]*(\s[^<>]*)?/?>")
_AUTOLINK = re.compile(r"<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]{0,2048})>")
_AUTO_EMAIL = re.compile(r"<([^<>\s@]{1,200}@[^<>\s@]{1,200})>")
_MD_LINK = re.compile(rf"(?<!!)\[({_LABEL})\]{_TARGET}")
_REF_DEF = re.compile(r"^ {0,3}\[[^\]\n]{1,200}\]:[ \t]*<?([^\s>]{1,2048})>?[^\n]*$", re.MULTILINE)
_BARE = re.compile(r"(?:https?://|www\.|(?<![:\w/])//(?=[\w-]+\.))[^\s<>()\[\]]+", re.IGNORECASE)
_TRAIL = ".,;:!?'\"”’)"


def norm_url(url: str) -> str:
    """lower-case scheme and host, drop default port, trailing `/` and fragment. Returns "" for a URL that browsers
    and parsers read differently (a backslash, or `user@host`), so it never equals an allowed source."""
    u = url.strip()
    if u.lower().startswith("www."):
        u = "http://" + u
    elif u.startswith("//"):
        u = "https:" + u
    if "\\" in u:
        return ""
    try:
        p = urlsplit(u)
        port = p.port  # raises ValueError for "host:PORT" or an out-of-range number
    except ValueError:
        return ""
    if "@" in p.netloc:
        return ""
    scheme = p.scheme.lower()
    host = (p.hostname or "").lower()
    default = (scheme == "http" and port == 80) or (scheme == "https" and port == 443)
    netloc = host + (f":{port}" if port and not default else "")
    path = p.path.rstrip("/")
    return urlunsplit((scheme, netloc, path, p.query, ""))


def code_ranges(text: str) -> list[tuple[int, int]]:
    """(start, end) of every fenced block and inline code span, in order (the same rule as the policy itself)."""
    return [m.span() for m in _FENCE.finditer(text)]


def _split_code(text: str) -> list[tuple[bool, str]]:
    out: list[tuple[bool, str]] = []
    last = 0
    for m in _FENCE.finditer(text):
        if m.start() > last:
            out.append((False, text[last : m.start()]))
        out.append((True, m.group(0)))
        last = m.end()
    if last < len(text):
        out.append((False, text[last:]))
    return out


def _link_url(inner: str) -> str:
    """The destination inside `(...)`: `<url with spaces>` or the first word (a title may follow)."""
    inner = inner.strip()
    if inner.startswith("<"):
        return inner[1:].split(">", 1)[0]
    return inner.split(None, 1)[0] if inner else ""


def apply(text: str, source_urls: list[str], cfg: dict[str, Any]) -> tuple[str, int]:
    """Returns (text, removedUrls)."""
    max_chars = int(cfg.get("maxChars", 12000))
    text = text[: max_chars * 2]  # the patterns below are bounded, but never scan far past what can be kept
    allowed = {n for n in (norm_url(u) for u in source_urls if u) if n}
    removed_text = (cfg.get("links") or {}).get("removedText", "[link removed]")
    only_sources = (cfg.get("links") or {}).get("allowSourceUrlsOnly", True)
    removed = 0

    def ok(url: str) -> bool:
        n = norm_url(url)
        return bool(n) and (not only_sources or n in allowed)

    kept: list[str] = []  # links that stay; protected from the later passes

    def protect(s: str) -> str:
        kept.append(s)
        return f"\x00{len(kept) - 1}\x00"

    def link(m: re.Match[str]) -> str:
        nonlocal removed
        if ok(_link_url(m.group(2))):
            return protect(m.group(0))
        removed += 1
        return m.group(1)

    def autolink(m: re.Match[str]) -> str:
        nonlocal removed
        if ok(m.group(1)):
            return protect(m.group(0))
        removed += 1
        return removed_text

    def ref_def(m: re.Match[str]) -> str:
        nonlocal removed
        if ok(m.group(1)):
            return protect(m.group(0))
        removed += 1
        return ""

    def bare(m: re.Match[str]) -> str:
        nonlocal removed
        url = m.group(0)
        tail = ""
        while url and url[-1] in _TRAIL:
            tail, url = url[-1] + tail, url[:-1]
        if ok(url):
            return url + tail
        removed += 1
        return removed_text + tail

    parts: list[str] = []
    for is_code, seg in _split_code(text.replace("\x00", "")):
        if is_code:
            parts.append(seg)
            continue
        if cfg.get("removeImages", True):
            seg = _IMG_TAG.sub("", _MD_IMAGE.sub("", seg))
        seg = _AUTOLINK.sub(autolink, seg)
        seg = _AUTO_EMAIL.sub(lambda m: m.group(1), seg)  # plain text, not a mailto link
        if cfg.get("stripHtml", True):
            seg = _HTML_TAG.sub("", seg)
        seg = _REF_DEF.sub(ref_def, seg)
        seg = _MD_LINK.sub(link, seg)
        seg = _BARE.sub(bare, seg)
        parts.append(seg)
    out = re.sub(r"\x00(\d+)\x00", lambda m: kept[int(m.group(1))], "".join(parts))
    # Lines emptied by image removal are dropped.
    out = re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", out)
    return cut(out, max_chars), removed


def cut(text: str, max_chars: int) -> str:
    """Cut at a paragraph boundary at or before max_chars."""
    if len(text) <= max_chars:
        return text
    head = text[:max_chars]
    i = head.rfind("\n\n")
    return (head[:i] if i > max_chars // 2 else head).rstrip()
