"""House style for text answers (HARNESS.md §9.3).

Every model writes Markdown its own way: `*`, `+` or `•` bullets, a bold line where another writes a heading, LaTeX
that the app cannot draw, formula lines that Markdown joins into one, "I hope this helps!" at the end. `restyle`
rewrites an answer into one shape, so the same answer looks the same whichever model wrote it. Pure and
deterministic; fenced code and inline code are never changed; running it twice gives the same text.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

# --------------------------------------------------------------------------------------------------- LaTeX → text

_SUP = str.maketrans("0123456789+-=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ")
_SUB = str.maketrans("0123456789+-=()aehijklmnoprstuvx", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ")
_SUP_OK = frozenset("0123456789+-=()ni")
_SUB_OK = frozenset("0123456789+-=()aehijklmnoprstuvx")

_SYMBOLS = {
    "times": "×", "cdot": "·", "div": "÷", "pm": "±", "mp": "∓", "leq": "≤", "le": "≤", "geq": "≥", "ge": "≥",
    "neq": "≠", "ne": "≠", "approx": "≈", "equiv": "≡", "sim": "∼", "propto": "∝", "infty": "∞",
    "rightarrow": "→", "to": "→", "longrightarrow": "→", "leftarrow": "←", "Rightarrow": "⇒", "implies": "⇒",
    "Leftarrow": "⇐", "leftrightarrow": "↔", "Leftrightarrow": "⇔", "iff": "⇔", "circ": "∘", "degree": "°",
    "angle": "∠", "triangle": "△", "perp": "⊥", "parallel": "∥", "sum": "Σ", "prod": "Π", "int": "∫",
    "partial": "∂", "nabla": "∇", "forall": "∀", "exists": "∃", "in": "∈", "notin": "∉", "subset": "⊂",
    "subseteq": "⊆", "cup": "∪", "cap": "∩", "emptyset": "∅", "ldots": "…", "dots": "…", "cdots": "…",
    "langle": "⟨", "rangle": "⟩", "lfloor": "⌊", "rfloor": "⌋", "lceil": "⌈", "rceil": "⌉", "ast": "*",
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε", "varepsilon": "ε", "zeta": "ζ",
    "eta": "η", "theta": "θ", "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ",
    "pi": "π", "rho": "ρ", "sigma": "σ", "tau": "τ", "upsilon": "υ", "phi": "φ", "varphi": "φ", "chi": "χ",
    "psi": "ψ", "omega": "ω", "Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π",
    "Sigma": "Σ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
    "quad": " ", "qquad": " ", "left": "", "right": "", "big": "", "Big": "", "bigg": "", "Bigg": "",
    "displaystyle": "", "limits": "", "nolimits": "",
}  # fmt: skip
_FUNCS = frozenset(
    "log ln lg sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh lim max min exp gcd det".split()
)
_WRAPPERS = "text|textbf|textit|textrm|mathrm|mathbf|mathit|mathsf|mathtt|mathcal|operatorname|boxed|mbox|hbox"
_ACCENTS = "vec|hat|bar|overline|underline|tilde|widehat|widetilde|dot|ddot"
_BLACKBOARD = {"R": "ℝ", "N": "ℕ", "Z": "ℤ", "Q": "ℚ", "C": "ℂ"}

_ARG = r"\{([^{}]{0,200})\}"
_FRAC = re.compile(rf"\\[dt]?frac\s*{_ARG}\s*{_ARG}")
_BINOM = re.compile(rf"\\binom\s*{_ARG}\s*{_ARG}")
_SQRT = re.compile(rf"\\sqrt\s*(?:\[([^\]{{}}]{{0,8}})\])?\s*{_ARG}")
_WRAP = re.compile(rf"\\(?:{_WRAPPERS})\s*{_ARG}")
_ACCENT = re.compile(rf"\\(?:{_ACCENTS})\s*{_ARG}")
_BB = re.compile(r"\\mathbb\s*\{([A-Z])\}")
_ENV = re.compile(r"\\(?:begin|end)\s*\{[a-z*]{1,20}\}")
_DEGREE = re.compile(r"\^\s*(?:\{\s*\\circ\s*\}|\\circ\b)")
_SCRIPT = re.compile(r"([\^_])\s*(?:\{([^{}]{0,40})\}|(-?\d+|[A-Za-z]))")
_COMMAND = re.compile(r"\\([A-Za-z]+)")
_SPACING = re.compile(r"\\[,;:! ]")
_ESCAPED = re.compile(r"\\([%$#&_{}])")
_SIMPLE = re.compile(r"\d+(?:\.\d+)?|[A-Za-zα-ωΑ-Ω][⁰¹²³⁴⁵⁶⁷⁸⁹]?")

_DISPLAY = re.compile(r"\$\$(.{1,600}?)\$\$|\\\[(.{1,600}?)\\\]", re.DOTALL)
_INLINE_PAREN = re.compile(r"\\\((.{1,300}?)\\\)")
_INLINE_DOLLAR = re.compile(r"(?<![\\\w$])\$(?![\s$])([^$\n]{1,200}?)(?<![\s\\])\$(?![\w$])")
_MATHY = re.compile(r"[\\^_=+<>{}]|^[A-Za-z0-9.,()°%-]{1,12}$")
_BARE_TEX = re.compile(r"\\(?:[dt]?frac|sqrt|boxed|text)\s*[\[{]")
_PLAIN_POWER = re.compile(r"(?<=[\w)\]])\^(-?\d{1,3})(?!\d)")


def _group(s: str) -> str:
    s = s.strip()
    return s if _SIMPLE.fullmatch(s) else f"({s})"


def _script(m: re.Match[str]) -> str:
    body = (m.group(2) if m.group(2) is not None else m.group(3)).strip()
    if not body:
        return ""
    compact = body.replace(" ", "")
    if m.group(1) == "^":
        return compact.translate(_SUP) if set(compact) <= _SUP_OK else f"^{_group(body)}"
    return compact.translate(_SUB) if set(compact) <= _SUB_OK else f"_{body}"


def _command(m: re.Match[str]) -> str:
    name = m.group(1)
    if name in _SYMBOLS:
        return _SYMBOLS[name]
    return name if name in _FUNCS else m.group(0)


def _frac(m: re.Match[str]) -> str:
    top, bottom = _group(m.group(1)), _group(m.group(2))
    return f"{top}/{bottom}" if "(" not in top + bottom else f"{top} / {bottom}"


def tex_to_text(tex: str) -> str:
    """One LaTeX formula as readable plain text: `\\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}` → `(-b ± √(b²-4ac))/(2a)`."""
    s = _ENV.sub(" ", tex).replace("&", " ")
    s = _DEGREE.sub("°", s)
    for _ in range(8):  # innermost braces first
        before = s
        s = _WRAP.sub(lambda m: m.group(1), s)
        s = _ACCENT.sub(lambda m: m.group(1), s)
        s = _BB.sub(lambda m: _BLACKBOARD.get(m.group(1), m.group(1)), s)
        s = _SCRIPT.sub(_script, s)
        s = _SQRT.sub(
            lambda m: (
                {"": "√", "2": "√", "3": "∛", "4": "∜"}.get((m.group(1) or "").strip(), f"{m.group(1)}√")
                + _group(m.group(2))
            ),
            s,
        )
        s = _FRAC.sub(_frac, s)
        s = _BINOM.sub(lambda m: f"C({m.group(1).strip()}, {m.group(2).strip()})", s)
        if s == before:
            break
    s = s.replace("\\\\", "\n")
    s = _SPACING.sub(" ", s)
    s = _ESCAPED.sub(r"\1", s)
    s = _COMMAND.sub(_command, s)
    s = s.replace("{", "").replace("}", "")
    lines = [re.sub(r"[ \t]{2,}", " ", ln).strip() for ln in s.split("\n")]
    return "\n".join(ln for ln in lines if ln)


def _math(text: str) -> str:
    """Math delimiters removed and their formulas written as text. The app renders no LaTeX, so `$x^2$` would be
    shown with its dollar signs."""

    def display(m: re.Match[str]) -> str:
        """A display formula gets its own line(s), at the indentation of the text it belongs to."""
        formula = tex_to_text(m.group(1) if m.group(1) is not None else m.group(2))
        src = m.string
        line_start = src.rfind("\n", 0, m.start()) + 1
        before = src[line_start : m.start()]
        pad = " " * (len(before) - len(before.lstrip(" ")))
        body = ("\n" + pad).join(formula.split("\n"))
        head = "" if not before.strip() else "\n" + pad
        rest = src[m.end() : src.find("\n", m.end()) if "\n" in src[m.end() :] else len(src)]
        return head + body + ("\n" + pad if rest.strip() else "")

    def dollar(m: re.Match[str]) -> str:
        inner = m.group(1)
        return tex_to_text(inner) if _MATHY.search(inner) else m.group(0)

    text = _DISPLAY.sub(display, text)
    text = _INLINE_PAREN.sub(lambda m: tex_to_text(m.group(1)), text)
    text = _INLINE_DOLLAR.sub(dollar, text)
    if _BARE_TEX.search(text):
        text = "\n".join(tex_to_text(ln) if _BARE_TEX.search(ln) else ln for ln in text.split("\n"))
    return text


# ------------------------------------------------------------------------------------------------- inline pieces

_CODE_SPAN = re.compile(r"(`+)(?:(?!\1).)+?\1")
_UNDERSCORE_BOLD = re.compile(r"(?<![\w\\])__(?=\S)([^_\n]{1,200}?)(?<=\S)__(?!\w)")
_LABEL_COLON = re.compile(r"^(\*{1,2})(?=\S)([^*\n]{1,80}?)(?<=[^\s:*])\1\s?[:：](?=\s|$)")
_LABEL_DASH = re.compile(r"^(\*\*)(?=\S)([^*\n]{1,80}?)(?<=[^\s:*.!?])\*\*\s[-–—]\s(?=\S)")
_BOLD = re.compile(r"\*\*")


_SUB_DIGITS = str.maketrans("0123456789", "₀₁₂₃₄₅₆₇₈₉")
_formula_cache: dict[tuple[str, ...], re.Pattern[str] | None] = {}


def _formulas(cfg: dict[str, Any]) -> re.Pattern[str] | None:
    """One pattern for the chemical formulas of rules/harness.yaml → style.chemicalFormulas (CO2 → CO₂)."""
    names = tuple(str(x) for x in cfg.get("chemicalFormulas") or [])
    if names not in _formula_cache:
        alt = "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True))
        _formula_cache[names] = re.compile(rf"(?<![\w₀-₉])(?:{alt})(?![\w₀-₉])") if alt else None
    return _formula_cache[names]


def _outside_code(line: str, fn: Any) -> str:
    """Apply `fn` to the parts of a line that are not inline code."""
    out: list[str] = []
    last = 0
    for m in _CODE_SPAN.finditer(line):
        out.append(fn(line[last : m.start()]))
        out.append(m.group(0))
        last = m.end()
    out.append(fn(line[last:]))
    return "".join(out)


def _inline(text: str, cfg: dict[str, Any]) -> str:
    def fix(part: str) -> str:
        part = _UNDERSCORE_BOLD.sub(r"**\1**", part)
        if cfg.get("superscripts", True):
            part = _PLAIN_POWER.sub(lambda m: m.group(1).translate(_SUP), part)
        formulas = _formulas(cfg)
        if formulas is not None:
            part = formulas.sub(lambda m: m.group(0).translate(_SUB_DIGITS), part)
        return part

    text = _outside_code(text, fix)
    text = _LABEL_COLON.sub(r"\1\2:\1", text, count=1)  # **Label**: → **Label:**
    text = _LABEL_DASH.sub(r"**\2:** ", text, count=1)  # **Label** - text → **Label:** text
    if len(_BOLD.findall(_CODE_SPAN.sub("", text))) % 2 == 1:  # a lone ** would be shown as two asterisks
        if text.startswith("**"):  # "**Label: text" (never closed)
            text = text[2:]
        elif text.endswith("**"):
            text = text[:-2].rstrip()
    return text


# ------------------------------------------------------------------------------------------------------ line pass

_FENCE_OPEN = re.compile(r"^\s*(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$")
_ATX = re.compile(r"^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$")
_ATX_TIGHT = re.compile(r"^(#{2,6})(?=[^\s#])(.*)$")  # "##Heading" (a single # is left alone: "#1 reason")
_SETEXT = re.compile(r"^ {0,3}(={2,}|-{2,})[ \t]*$")
_RULE = re.compile(r"^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$")
_BULLET = re.compile(r"^([ \t]*)(?:[-*+•●▪◦‣·]|[–—](?=\s+\S))[ \t]+(\S.*)$")
_ORDERED = re.compile(r"^([ \t]*)\(?(\d{1,3})[.)][ \t]+(\S.*)$")
_TABLE_SEP = re.compile(r"^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$")
_BOLD_LINE = re.compile(r"^(?:\*\*|__)(?=\S)([^*_\n]{2,}?)(?<=\S)(?:\*\*|__)$")
_HEADING_WRAP = re.compile(r"^(\*\*|__|\*|_)(?=\S)(.+?)(?<=\S)\1$")
_TERMINAL = re.compile(r"[.!?។៕:;,)\]|`*…]$")
_COMPLETE = re.compile(r"[.!?។៕…:;)\]|`*\"'”’]\s*$")
_QUOTE = re.compile(r"^ {0,3}>")
_PSEUDO = 7  # heading level of a whole-line bold "fake heading" until levels are ranked


@dataclass
class _Line:
    kind: str  # blank | para | item | cont | heading | table | code | icode | quote | rule
    text: str
    indent: int = 0
    level: int = 0  # heading level
    ordered: bool = False
    gap: bool = False  # a blank line belongs before this line (continuation paragraph, start of a code block)


@dataclass
class _Level:
    raw: int  # indentation of the marker in the model's text
    out: int  # indentation we write
    width: int  # marker width we write ("- " = 2, "1. " = 3)
    ordered: bool
    n: int  # next number of an ordered list


def _indent_of(line: str) -> int:
    n = 0
    for ch in line:
        if ch == " ":
            n += 1
        elif ch == "\t":
            n += 4
        else:
            break
    return n


def _heading_text(text: str) -> str:
    text = re.sub(r"[ \t]+#+$", "", text.strip()).strip()
    for _ in range(2):
        m = _HEADING_WRAP.match(text)
        if not m:
            break
        text = m.group(2).strip()
    return text.rstrip(":：").strip()


def _is_table_row(line: str) -> bool:
    s = line.strip()
    return s.startswith("|") and s.count("|") >= 2


def _parse(text: str, cfg: dict[str, Any]) -> list[_Line]:
    """Classify every line and rewrite markers, numbering and indentation. Blank-line policy comes later."""
    max_bold = int(cfg.get("boldLineToHeadingMaxChars", 70))
    drop_rules = bool(cfg.get("dropRules", True))
    raw = text.split("\n")
    out: list[_Line] = []
    stack: list[_Level] = []
    fence: tuple[str, int] | None = None  # (marker char, length) of the open code fence
    fence_indent = 0  # indentation we write for the fence
    fence_shift = 0  # written minus original indentation, applied to the code lines too
    blank_before = True

    def close_lists() -> None:
        stack.clear()

    i = 0
    while i < len(raw):
        line = raw[i].rstrip()
        i += 1
        if fence is not None:  # inside code: copied as it is
            m = re.match(r"^\s*(`{3,}|~{3,})\s*$", line)
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= fence[1]:
                out.append(_Line("code", " " * fence_indent + "`" * fence[1], fence_indent))
                fence = None
            elif fence_shift >= 0:
                out.append(_Line("code", (" " * fence_shift + line) if line else line, fence_indent))
            else:
                drop = min(-fence_shift, len(line) - len(line.lstrip(" ")))
                out.append(_Line("code", line[drop:], fence_indent))
            blank_before = False
            continue
        if not line.strip():
            out.append(_Line("blank", ""))
            blank_before = True
            continue

        ind = _indent_of(line)
        body = line.strip()

        m = _FENCE_OPEN.match(line) if body[:3] in ("```", "~~~") else None
        if m:
            fence = (body[0], len(m.group(1)))
            while stack and ind < stack[-1].raw + 1:  # a fence indented under a list item stays inside that item
                stack.pop()
            fence_indent = stack[-1].out + stack[-1].width if stack else 0
            fence_shift = fence_indent - ind
            opener = " " * fence_indent + "`" * fence[1] + m.group(2).lower()
            out.append(_Line("code", opener, fence_indent, gap=True))
            blank_before = False
            continue

        m = _ATX.match(line) or (_ATX_TIGHT.match(body) if ind == 0 else None)
        if m:
            close_lists()
            title = _heading_text(m.group(2) or "")
            if title:
                out.append(_Line("heading", title, level=len(m.group(1))))
            blank_before = False
            continue

        prev = out[-1] if out else None
        if _SETEXT.match(line) and prev is not None and prev.kind == "heading":
            continue  # an underline under a line that is already a heading
        if _SETEXT.match(line) and prev is not None and prev.kind == "para" and not stack:
            underline = body[0]
            short = len(prev.text) <= max_bold and not re.search(r"[.!?។]$", prev.text)
            if underline == "=" or short:  # a real setext heading
                out[-1] = _Line("heading", _heading_text(prev.text), level=1 if underline == "=" else 2)
                blank_before = False
                continue
        if _RULE.match(line):
            if drop_rules:  # the separator goes; what it separated is kept apart by a blank line
                out.append(_Line("blank", ""))
                blank_before = True
                continue
            close_lists()
            out.append(_Line("rule", "---"))
            blank_before = False
            continue

        bare_table = "|" in line and (
            (prev is not None and prev.kind == "table")  # a row of a table written without edge pipes
            or (i < len(raw) and "|" in raw[i] and _TABLE_SEP.match(raw[i]) is not None)  # its header row
        )
        if _is_table_row(line) or bare_table:
            close_lists()
            out.append(_Line("table", body))
            blank_before = False
            continue

        if _QUOTE.match(line):
            close_lists()
            out.append(_Line("quote", body))
            blank_before = False
            continue

        mb = _BULLET.match(line)
        mo = None if mb else _ORDERED.match(line)
        if mb or mo:
            ordered = mo is not None
            if not stack:
                stack.append(_Level(ind, 0, 0, ordered, 0))
            elif ind > stack[-1].raw + 1:  # deeper than the current item: a nested list
                parent = stack[-1]
                stack.append(_Level(ind, parent.out + parent.width, 0, ordered, 0))
            else:
                while len(stack) > 1 and ind < stack[-1].raw - 1 and ind <= stack[-2].raw + 1:
                    stack.pop()
                if stack[-1].ordered != ordered:  # the list type changed at this level: a new list
                    stack[-1].ordered, stack[-1].n = ordered, 0
                stack[-1].raw = ind
            lv = stack[-1]
            if ordered:
                number = int(mo.group(2)) if lv.n == 0 else lv.n  # type: ignore[union-attr]
                lv.n = number + 1
                marker = f"{number}. "
                content = mo.group(3)  # type: ignore[union-attr]
            else:
                marker = "- "
                content = mb.group(2)  # type: ignore[union-attr]
            lv.width = len(marker)
            out.append(_Line("item", marker + _inline(content.strip(), cfg), lv.out, ordered=ordered))
            blank_before = False
            continue

        mbl = _BOLD_LINE.match(body)
        nxt = next((x for x in raw[i:] if x.strip()), None)
        inner = mbl.group(1).strip() if mbl else ""
        # "**What is it?**" or "**Key steps:**" alone on a line is a section label even inside a run of lines
        label_end = bool(re.search(r"[?？:：]$", inner))
        fake_heading = bool(
            mbl
            and nxt is not None
            and len(body) <= max_bold + 4
            and re.search(r"[^\W\d_]", inner)
            and not re.search(r"[=≈≠<>×÷±→]", inner)  # a bold formula line is not a heading
            and (blank_before or not out or out[-1].kind != "para" or label_end)  # nor is a bold line in a paragraph
            and not re.search(r"[.!,;]$", inner)
            # "Key Steps:" is a section label; "Example:" / "Note:" (one word) stays a bold label; a long lead-in
            # sentence ending in ":" is text
            and not (re.search(r"[:：]$", inner) and not 2 <= len(inner.split()) <= 8)
            and (not stack or ind <= stack[0].raw)
        )
        if fake_heading and mbl and re.search(r"[:：]$", inner):
            mbl = re.match(r"(?s)^(.*)$", inner.rstrip(":：").rstrip())  # "Key Steps:" → heading "Key Steps"
        long_bold = bool(  # a whole bold line too long for a heading: plain text, not a fake document title
            mbl and not fake_heading and nxt is not None and len(body) > max_bold + 4 and blank_before
        )
        if long_bold and mbl:
            body = inner
        # plain text: a new paragraph, or more text of the current list item
        if stack and not fake_heading and (not blank_before or ind > stack[0].raw):
            while len(stack) > 1 and blank_before and ind <= stack[-1].raw:
                stack.pop()
            lv = stack[-1]
            out.append(_Line("cont", _inline(body, cfg), lv.out + lv.width, gap=blank_before))
            blank_before = False
            continue
        close_lists()
        last = next((x for x in reversed(out) if x.kind != "blank"), None)
        if ind >= 4 and last is not None and (blank_before or last.kind == "icode"):
            out.append(_Line("icode", line, gap=blank_before))  # an indented code block: left alone
            blank_before = False
            continue
        if fake_heading and mbl:
            out.append(_Line("heading", mbl.group(1).strip(), level=_PSEUDO))  # "**Causes**" on its own line
        else:
            out.append(_Line("para", _inline(body, cfg)))
        blank_before = False
    if fence is not None:
        out.append(_Line("code", " " * fence_indent + "```", fence_indent))
    return out


_TITLE_SMALL_WORDS = frozenset("a an the of in on and or for to vs with by at from".split())


def _title_like(text: str) -> bool:
    """ "The Water Cycle", "Photosynthesis": words in Title Case and no sentence end. "Paris is the capital" is a
    sentence, and a sentence on the first line may be the answer itself, so it is never treated as a title."""
    words = re.findall(r"[^\W\d_]+", text)
    if not words or re.search(r"[.!?។]$", text.strip()):
        return False
    return all(w[0].isupper() or w in _TITLE_SMALL_WORDS for w in words)


def _rank_headings(lines: list[_Line], cfg: dict[str, Any]) -> None:
    """The largest heading an answer uses becomes `##`, the next `###`; a title line above everything is dropped."""
    top = int(cfg.get("topHeading", 2))
    depth = max(1, int(cfg.get("maxHeadingDepth", 2)))
    content = [x for x in lines if x.kind != "blank"]
    heads = [x for x in content if x.kind == "heading"]
    while cfg.get("dropTitle", True) and len(content) > 1 and content[0].kind == "heading":
        first = content[0]
        titled = _title_like(first.text)
        if first.level == _PSEUDO:
            over_real = len(heads) > 1 and all(h.level != _PSEUDO for h in heads[1:])
            plain_title = titled and len(first.text.split()) >= 2 and not re.search(r"[\d:：]", first.text)
            if over_real and plain_title:
                pass  # "**The Water Cycle**" above real headings: a title
            elif re.search(r"[?？]$", first.text) and len(heads) > 1:
                break  # "**What is X?**" opening a run of sections: the first section heading, not the answer
            elif not over_real and not titled and re.search(r"[?？]$", first.text):
                first.kind, first.text = "para", first.text  # a lone bold question on top: plain text
                heads = heads[1:]
                break
            elif over_real or not titled:
                first.kind, first.text = "para", f"**{first.text}**"  # may be the answer itself: stays as written
                heads = heads[1:]
                break
            else:
                break
        elif not (first.level == 1 and titled and sum(1 for h in heads if h.level == 1) == 1):
            break
        first.kind, first.text = "blank", ""  # the title restates the question; the answer starts below it
        content, heads = content[1:], heads[1:]
    order = sorted({h.level for h in heads})
    for h in heads:
        h.level = top + min(order.index(h.level), depth - 1)


def _table(rows: list[str]) -> list[str]:
    """Rows trimmed, bold removed from header cells (headers are already bold), separator row guaranteed."""

    def cells(row: str) -> list[str]:
        return [c.strip() for c in row.strip().strip("|").split("|")]

    if any("\\|" in r or "`" in r for r in rows):  # a pipe may be cell text here: only trim the rows
        return [r.strip() for r in rows]
    head = [re.sub(r"^\*\*(.+)\*\*$", r"\1", c) for c in cells(rows[0])]
    sep = next((cells(r) for r in rows[1:2] if _TABLE_SEP.match(r)), [])
    marks = []
    for k in range(len(head)):
        c = sep[k] if k < len(sep) else ""
        marks.append((":" if c.startswith(":") else "") + "---" + (":" if c.endswith(":") and len(c) > 1 else ""))
    out = ["| " + " | ".join(head) + " |", "| " + " | ".join(marks) + " |"]
    for r in rows[1:]:
        if not _TABLE_SEP.match(r):
            out.append("| " + " | ".join(cells(r)) + " |")
    return out


def _wrapped_prose(block: list[str]) -> bool:
    """True when a paragraph was hard-wrapped at a fixed width (its newlines are not meant as line breaks)."""
    if len(block) < 3:
        return False
    inner = block[:-1]
    return all(55 <= len(x) <= 110 for x in inner) and sum(1 for x in inner if _TERMINAL.search(x)) <= len(inner) // 3


def _render(lines: list[_Line], cfg: dict[str, Any]) -> str:
    out: list[str] = []
    prev: _Line | None = None
    hard = bool(cfg.get("hardBreaks", True))
    i = 0
    n = len(lines)
    while i < n:
        ln = lines[i]
        if ln.kind == "blank":
            i += 1
            continue
        if ln.kind == "table":
            j = i
            while j < n and lines[j].kind == "table":
                j += 1
            if out:
                out.append("")
            out += _table([x.text for x in lines[i:j]])
            prev, i = lines[j - 1], j
            continue
        if ln.kind == "para":
            j = i
            while j < n and lines[j].kind == "para":
                j += 1
            block = [x.text for x in lines[i:j]]
            if out:
                out.append("")
            if hard and not _wrapped_prose(block):
                out += [x + "  " for x in block[:-1]] + block[-1:]
            else:
                out += block
            prev, i = lines[j - 1], j
            continue
        in_list = prev is not None and prev.kind in ("item", "cont")
        if ln.kind == "item":
            after_nested_code = prev is not None and prev.kind == "code" and prev.indent > 0
            if out and not in_list and not after_nested_code:
                out.append("")
            out.append(" " * ln.indent + ln.text)
        elif ln.kind == "cont":
            if ln.gap:
                out.append("")
            elif hard and out and out[-1].strip() and prev is not None and prev.kind in ("item", "cont"):
                out[-1] = out[-1] + "  "
            out.append(" " * ln.indent + ln.text)
        elif ln.kind == "heading":
            if out:
                out.append("")
            # a bold label line not ranked (reflow only) stays a bold line, never a 7-level heading
            out.append(f"**{ln.text}**" if ln.level >= _PSEUDO else "#" * ln.level + " " + ln.text)
        elif ln.kind in ("code", "icode"):
            if out and out[-1] != "" and (ln.gap or prev is None or prev.kind != ln.kind):
                out.append("")
            out.append(ln.text)
        else:  # quote, rule
            if out and (prev is None or prev.kind != "quote" or ln.kind != "quote"):
                out.append("")
            out.append(ln.text)
        prev = ln
        i += 1
    return "\n".join(out)


# ------------------------------------------------------------------------------------------- opener and sign-off

_SENT_SPLIT = re.compile(r"(?<=[.!?។៕])[ \t]+(?=\S)")
_NOTE_LABEL = re.compile(r"^\*{0,2}(?:note|p\.?s\.?)\*{0,2}\s{0,2}:\*{0,2}\s{0,2}", re.IGNORECASE)
_CITE_TAIL = re.compile(r"(?:\s*\[\d+(?:\s*,\s*\d+)*\])+\s*[.!?។]?\s*$")


def _strip_opener(text: str, patterns: list[re.Pattern[str]]) -> str:
    """Filler before the answer ("Sure!", "Great question!", "Answer:") is removed; the answer itself starts."""
    for _ in range(50):
        m = next((m for m in (p.match(text) for p in patterns) if m and m.end() > 0), None)
        if not m:
            break
        rest = text[m.end() :].lstrip()
        if not rest:
            break
        text = rest[0].upper() + rest[1:] if rest[0].islower() else rest
    return text


def strip_hedge(text: str, patterns: list[re.Pattern[str]]) -> str:
    """Closing knowledge hedges ("I am not sure about the most current information on X.") removed from the end."""
    out = _strip_closer(text, patterns)
    return re.sub(r"\n{3,}", "\n\n", out).rstrip() if out != text else text


def _strip_closer(text: str, patterns: list[re.Pattern[str]]) -> str:
    """Sign-off sentences at the very end ("I hope this helps!", "Let me know if…") are removed."""
    if not patterns:
        return text
    for _ in range(50):
        body = text.rstrip()
        cut = body.rfind("\n")
        last = body[cut + 1 :]
        if not last.strip() or last.lstrip().startswith(("```", "|", "#")):
            break
        head = re.match(r"^\s*(?:[-*+]|\d+[.)])\s+", last)
        if head:  # never shorten a list item
            break
        sentences = _SENT_SPLIT.split(last.strip())
        tail = _CITE_TAIL.sub("", sentences[-1]).strip().strip("*_").strip()
        tail = _NOTE_LABEL.sub("", tail)
        if not tail or not any(p.match(tail) for p in patterns):
            break
        kept = " ".join(sentences[:-1]).strip()
        candidate = (body[: cut + 1] + kept).rstrip()
        if not candidate.strip():
            break  # the whole answer was a sign-off: keep it
        text = candidate
    return text


# ------------------------------------------------------------------------------------------------------- entry

_FENCE_LINE = re.compile(r"^\s*(`{3,}|~{3,})")


def _split_code(text: str) -> list[tuple[bool, str]]:
    """Split into (is fenced code, text) parts so the math pass never touches code."""
    parts: list[tuple[bool, str]] = []
    buf: list[str] = []
    marker: str | None = None
    for line in text.split("\n"):
        m = _FENCE_LINE.match(line)
        if marker is None and m:
            if buf:
                parts.append((False, "\n".join(buf)))
            buf, marker = [line], m.group(1)[0]
        elif marker is not None:
            buf.append(line)
            if m and m.group(1)[0] == marker and line.strip() == m.group(1):
                parts.append((True, "\n".join(buf)))
                buf, marker = [], None
        else:
            buf.append(line)
    if buf:
        parts.append((marker is not None, "\n".join(buf)))
    return parts


def cut_at_leak(text: str, tokens: list[str]) -> str:
    """A chat-template token in the answer means the model ran past its turn: everything from it on is dropped."""
    changed, stripped = True, False
    while changed:  # stray tokens before the answer
        changed = False
        text = text.lstrip()
        for tok in tokens:
            if tok and text.startswith(tok):
                text, changed, stripped = text[len(tok) :], True, True
    if stripped:  # "<|im_start|>assistant\n…": the role name of the template is not part of the answer
        text = re.sub(r"^\s*(?:assistant|model)[ \t]*\n", "", text, count=1, flags=re.IGNORECASE)
    end = len(text)
    for tok in tokens:
        i = text.find(tok) if tok else -1
        while i != -1 and text.count("`", 0, i) % 2 == 1:  # quoted as code: the answer is talking about the token
            i = text.find(tok, i + 1)
        if i != -1:
            end = min(end, i)
    return text[:end]


def trim_cut_off(text: str, min_keep: float = 0.5) -> str:
    """An answer stopped by the length limit ends mid-sentence: drop the unfinished part (and a heading or
    "here are the steps:" line that now leads nowhere), as long as most of the answer stays."""
    original = text.rstrip()
    if not original or original.count("```") % 2 == 1:
        return text
    lines = original.split("\n")
    last = lines[-1]
    table_row = last.strip().startswith("|")
    if (table_row and not last.rstrip().endswith("|")) or (not table_row and not _COMPLETE.search(last)):
        pieces = _SENT_SPLIT.split(last)
        if len(pieces) > 1 and not table_row:
            lines[-1] = last[: last.rfind(pieces[-1])].rstrip()
        else:
            lines.pop()
    while lines and (
        not lines[-1].strip() or lines[-1].lstrip().startswith("#") or lines[-1].rstrip().endswith((":", "："))
    ):
        lines.pop()
    out = "\n".join(lines).rstrip()
    if out.endswith("  "):
        out = out.rstrip()
    return out if len(out) >= len(original) * min_keep else text


def restyle(text: str, cfg: dict[str, Any] | None, patterns: dict[str, list[re.Pattern[str]]] | None = None) -> str:
    """The answer in the house format. `cfg` is rules/harness.yaml → style."""
    cfg = cfg or {}
    if not cfg.get("enabled", True):
        return text
    if not text.strip():
        return ""
    patterns = patterns or {}
    for _ in range(4):  # a removed title or opener can uncover another one: repeat until nothing changes
        before = text
        text = _once(text, cfg, patterns)
        if text == before:
            break
    return text


def verdict_first(text: str, verdicts: list[re.Pattern[str]]) -> str:
    """A verdict or direct answer written as the opening heading ("## False", "### **Yes**") becomes plain text at the
    start of the first sentence ("False. The Great Wall …"): an answer never opens with a heading that is the answer
    (owner 2026-12-02). Patterns: rules/harness.yaml → style.verdictHeadings (matched against the heading's words)."""
    if not verdicts:
        return text
    lines = text.split("\n")
    i = next((k for k, ln in enumerate(lines) if ln.strip()), None)
    if i is None:
        return text
    m = re.match(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$", lines[i])
    if not m:
        return text
    word = re.sub(r"[*_`]", "", m.group(1)).strip().rstrip(".:!។")
    if not word or not any(p.fullmatch(word) for p in verdicts):
        return text
    word = re.split(r"\s{0,2}[:–]\s{0,2}", word)[-1].strip() or word  # "Verdict: False" → "False"
    word = word[:1].upper() + word[1:]
    end = "។" if re.search(r"[\u1780-\u17ff]", word) else "."
    j = next((k for k in range(i + 1, len(lines)) if lines[k].strip()), None)
    nxt = lines[j] if j is not None else ""
    if j is not None and not re.match(r"^\s*(#|[-*+]\s|\d+[.)]\s|\||```|>)", nxt):
        return "\n".join([*lines[:i], f"{word}{end} {nxt.strip()}", *lines[j + 1 :]])
    return "\n".join([*lines[:i], f"{word}{end}", *lines[i + 1 :]])


def _once(text: str, cfg: dict[str, Any], patterns: dict[str, list[re.Pattern[str]]]) -> str:
    text = verdict_first(text, patterns.get("style.verdictHeadings", []))
    if cfg.get("latexToText", True):
        text = "\n".join(seg if is_code else _outside_lines(seg) for is_code, seg in _split_code(text))
    lines = _parse(text, cfg)
    _rank_headings(lines, cfg)
    text = _render(lines, cfg).strip()
    text = _strip_opener(text, patterns.get("style.openers", []))
    text = _strip_closer(text, patterns.get("style.closers", []))
    return text.strip()


def reflow(text: str, cfg: dict[str, Any] | None) -> str:
    """Markers, numbering, indentation and blank lines only (for text that is already in the house format)."""
    cfg = cfg or {}
    if not cfg.get("enabled", True) or not text.strip():
        return text
    return _render(_parse(text, {**cfg, "dropTitle": False}), cfg).strip()


def _outside_lines(segment: str) -> str:
    """The math pass on text that is not fenced code, with inline code protected."""
    held: list[str] = []

    def hold(m: re.Match[str]) -> str:
        held.append(m.group(0))
        return f"\x00{len(held) - 1}\x00"

    out = _math(_CODE_SPAN.sub(hold, segment))
    return re.sub(r"\x00(\d+)\x00", lambda m: held[int(m.group(1))], out)
