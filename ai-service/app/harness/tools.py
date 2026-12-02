"""Deterministic tools (HARNESS.md §6.1–6.2): calculator and date/time. Code computes; the model only copies.

The calculator never uses `eval`: expressions go through a whitelist `ast` walk with exact `Fraction` arithmetic.
"""

from __future__ import annotations

import ast
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, getcontext
from fractions import Fraction
from functools import lru_cache
from typing import Any

from app.harness.digits import ASCII_TO_KHMER, KHMER_DIGIT, has_khmer, to_ascii

# ---------------------------------------------------------------- text with an origin map

_Spans = list[tuple[int, int]]


class _Mapped:
    """A rewritten string that remembers, for every character, the span of the original text it came from."""

    def __init__(self, text: str) -> None:
        self.text = text
        self.spans: _Spans = [(i, i + 1) for i in range(len(text))]

    def sub(self, pattern: re.Pattern[str], repl: Any) -> None:
        out: list[str] = []
        spans: _Spans = []
        last = 0
        for m in pattern.finditer(self.text):
            out.append(self.text[last : m.start()])
            spans += self.spans[last : m.start()]
            new = repl(m) if callable(repl) else m.expand(repl)
            a = self.spans[m.start()][0] if m.start() < len(self.spans) else len(self.text)
            b = self.spans[m.end() - 1][1] if m.end() > m.start() else a
            out.append(new)
            spans += [(a, b)] * len(new)
            last = m.end()
        out.append(self.text[last:])
        spans += self.spans[last:]
        self.text, self.spans = "".join(out), spans

    def origin(self, start: int, end: int) -> tuple[int, int]:
        return self.spans[start][0], self.spans[end - 1][1]


# ---------------------------------------------------------------- calculator detection (§6.1)

_W = re.IGNORECASE
_WORDS = [
    (re.compile(r"\bsquare root of\s*(\d+(?:\.\d+)?)", _W), r"sqrt(\1)"),
    (re.compile(r"\bto the power of\b", _W), "^"),
    (re.compile(r"\bmultiplied by\b", _W), "*"),
    (re.compile(r"\bdivided by\b", _W), "/"),
    (re.compile(r"\bplus\b", _W), "+"),
    (re.compile(r"\bminus\b", _W), "-"),
    (re.compile(r"\btimes\b", _W), "*"),
    (re.compile(r"\s*\bsquared\b", _W), "^2"),
    (re.compile(r"\s*\bcubed\b", _W), "^3"),
]
_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_X_BETWEEN = re.compile(r"(?<=\d)\s*[xX×]\s*(?=\d)")
_PERCENT_OF = re.compile(r"(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)", _W)
_PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*%")
# dates and times are blanked before the calculator looks (QA, 2026-12-02: "ថ្ងៃទី ១៥-១-២០២៦" gave -2012)
_DATES_TIMES = re.compile(
    r"\d{4}-\d{1,2}-\d{1,2}|(?<![\d.])\d{1,2}[-.]\d{1,2}[-.]\d{4}(?!\d)|\d{1,2}/\d{1,2}/\d{2,4}|\d{1,2}:\d{2}"
)
_CANDIDATE = re.compile(r"(?:sqrt\(|[\d.+\-*/^() ])+")
_HAS_OP = re.compile(r"[\d)]\s*[-+*/^]\s*[\d(s]|sqrt\(\s*[\d(]")
_RANGE = re.compile(r"\d+-\d+")
_CUES = re.compile(
    r"\b(calculate|compute|solve|evaluate|what is|what's|how much|how many|equals?)\b|=|ប៉ុន្មាន", re.IGNORECASE
)


@dataclass
class Calc:
    display: str  # the user's own spelling: "1234 × 5678"
    expression: str  # normalized: "1234*5678"
    result: str  # "7006652", "too large", "undefined (division by zero)"
    numeric: bool


#: Largest numerator/denominator the calculator will build (about 1200 decimal digits).
_MAX_BITS = 4096


@lru_cache(maxsize=256)
def _rx(pattern: str) -> re.Pattern[str]:
    return re.compile(pattern, re.IGNORECASE)


def _alt(words: list[str]) -> str:
    return "|".join(re.escape(str(w)) for w in sorted(words, key=len, reverse=True))


def _local_words(m: _Mapped, cfg: dict[str, Any]) -> None:
    """Operator, percent and "of" words from rules/harness.yaml → tools.calculator (Khmer): a word becomes a symbol
    only between two numbers, so a word that merely contains it ("ដកស្រង់") is never read as a sum."""
    for symbol, words in (cfg.get("operators") or {}).items():
        if words:
            m.sub(_rx(rf"(?<=[\d)])[ \t​]*(?:{_alt(words)})[ \t​]*(?=[\d(])"), f" {symbol} ")
    if cfg.get("percentWords"):
        m.sub(_rx(rf"(?<=\d)[ \t​]*(?:{_alt(cfg['percentWords'])})"), "%")
    if cfg.get("ofWords"):
        m.sub(_rx(rf"(?<=%)[ \t​]*(?:{_alt(cfg['ofWords'])})[ \t​]*(?=\d)"), " of ")


_LIST_NUMBER = re.compile(r"\d+(?:\.\d+)?")


def _shape(x: re.Match[str], to: str) -> str:
    """A fixed shape ("20% off 50", "average of 3, 4 and 5") as a plain expression; `list` gives {sum} and {n}."""
    g = {k: v for k, v in x.groupdict().items() if v is not None}
    if "list" in g:
        nums = _LIST_NUMBER.findall(g["list"])
        g["sum"], g["n"] = "+".join(nums), str(len(nums))
    return to.format(**g)


def find_expressions(text: str, cfg: dict[str, Any]) -> list[Calc]:
    m = _Mapped(text)
    m.sub(KHMER_DIGIT, lambda x: to_ascii(x.group(0)))  # one character for one: the display keeps Khmer digits
    _local_words(m, cfg)
    for pat, rep in _WORDS:
        m.sub(pat, rep)
    m.sub(re.compile("÷"), "/")
    m.sub(re.compile(r"\*\*"), "^")
    m.sub(_X_BETWEEN, "*")
    m.sub(_THOUSANDS, "")
    for s in cfg.get("shapes") or []:
        m.sub(_rx(str(s["pattern"])), lambda x, to=str(s["to"]): _shape(x, to))
    m.sub(_PERCENT_OF, lambda x: f"({x.group(1)}/100*{x.group(2)})")
    m.sub(_PERCENT, lambda x: f"({x.group(1)}/100)")
    m.sub(_DATES_TIMES, lambda x: " " * len(x.group(0)))

    non_space = len(re.sub(r"\s", "", text)) or 1
    cue = bool(_CUES.search(text)) or any(str(w) in text for w in cfg.get("cues") or [])
    out: list[Calc] = []
    for c in _CANDIDATE.finditer(m.text):
        raw = c.group(0)
        lead = len(raw) - len(raw.lstrip())
        expr = raw.strip()
        if not expr:
            continue
        # balance: drop unmatched outer parentheses picked up from the surrounding text
        while expr.count("(") > expr.count(")") and expr.startswith("("):
            expr, lead = expr[1:].lstrip(), lead + 1 + (len(expr[1:]) - len(expr[1:].lstrip()))
        while expr.count(")") > expr.count("(") and expr.endswith(")"):
            expr = expr[:-1].rstrip()
        if not (int(cfg["minExpressionChars"]) <= len(expr) <= int(cfg["maxExpressionChars"])):
            continue
        if not _HAS_OP.search(expr) or _RANGE.fullmatch(expr):
            continue
        start = c.start() + lead
        a, b = m.origin(start, start + len(expr))
        display = " ".join(text[a:b].split())
        covers = len(re.sub(r"\s", "", text[a:b])) / non_space >= 0.6
        leads = not text[:a].strip()  # "2+2 and tell me a joke", "7 times 8 in Khmer words": it opens the message
        if not (cue or covers or leads):
            continue
        result, numeric = evaluate(expr, cfg)
        if result is None:
            continue
        out.append(Calc(display=display, expression=expr, result=result, numeric=numeric))
        if len(out) >= int(cfg["maxExpressions"]):
            break
    return out


# ---------------------------------------------------------------- evaluation


class _TooLarge(Exception):
    pass


class _DivZero(Exception):
    pass


class _Reject(Exception):
    pass


def evaluate(expr: str, cfg: dict[str, Any]) -> tuple[str | None, bool]:
    """(formatted result, numeric) or (None, False) if the whitelist rejects the expression."""
    try:
        tree = ast.parse(expr.replace("^", "**"), mode="eval")
    except SyntaxError:
        return None, False
    max_exp = int(cfg["maxExponent"])
    max_mag = Fraction(Decimal(str(cfg["maxMagnitude"])))
    getcontext().prec = 40

    def bits(v: Fraction | Decimal) -> int:
        return max(v.numerator.bit_length(), v.denominator.bit_length()) if isinstance(v, Fraction) else 0

    def check(v: Fraction | Decimal) -> Fraction | Decimal:
        # Size, not only magnitude: (((10^-64)^64)^64)^64 is a tiny number with an astronomically long
        # denominator, and computing it froze the whole service.
        if abs(v) > max_mag or bits(v) > _MAX_BITS:
            raise _TooLarge
        return v

    def num(v: Fraction | Decimal) -> Decimal:
        return v if isinstance(v, Decimal) else Decimal(v.numerator) / Decimal(v.denominator)

    def walk(n: ast.AST) -> Fraction | Decimal:
        if isinstance(n, ast.Expression):
            return walk(n.body)
        if isinstance(n, ast.Constant) and type(n.value) in (int, float):
            return check(Fraction(repr(n.value)))
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.UAdd, ast.USub)):
            v = walk(n.operand)
            return -v if isinstance(n.op, ast.USub) else v
        if isinstance(n, ast.BinOp) and isinstance(n.op, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow)):
            a, b = walk(n.left), walk(n.right)
            if isinstance(n.op, ast.Pow):
                if abs(b) > max_exp:
                    raise _TooLarge
                if isinstance(b, Fraction) and b.denominator == 1 and isinstance(a, Fraction):
                    if a == 0 and b < 0:
                        raise _DivZero
                    if bits(a) * abs(int(b)) > _MAX_BITS:  # decided before the power is computed
                        raise _TooLarge
                    return check(a ** int(b))
                if num(a) < 0:
                    raise _Reject  # complex result
                return check(num(a) ** num(b))
            if isinstance(a, Decimal) or isinstance(b, Decimal):
                a, b = num(a), num(b)
            if isinstance(n.op, ast.Add):
                return check(a + b)
            if isinstance(n.op, ast.Sub):
                return check(a - b)
            if isinstance(n.op, ast.Mult):
                return check(a * b)
            if b == 0:
                raise _DivZero
            return check(a / b)
        if (
            isinstance(n, ast.Call)
            and isinstance(n.func, ast.Name)
            and n.func.id == "sqrt"
            and len(n.args) == 1
            and not n.keywords
        ):
            v = num(walk(n.args[0]))
            if v < 0:
                raise _Reject
            return check(v.sqrt())
        raise _Reject

    try:
        value = walk(tree)
    except _TooLarge:
        return "too large", False
    except _DivZero:
        return "undefined (division by zero)", False
    except (_Reject, InvalidOperation, OverflowError, ValueError, ZeroDivisionError):
        return None, False
    return fmt(value, int(cfg["significantDigits"])), True


def fmt(v: Fraction | Decimal, digits: int) -> str:
    if isinstance(v, Fraction) and v.denominator == 1:
        return str(v.numerator)
    d = v if isinstance(v, Decimal) else Decimal(v.numerator) / Decimal(v.denominator)
    if d == d.to_integral_value() and abs(d) < Decimal(10) ** 30:
        return str(int(d))
    if d == 0:
        return "0"
    exp = d.adjusted()  # exponent of the leading digit; float(d) underflowed to 0 for very small results
    if exp < -15:  # 0.000…0001 with hundreds of zeros is unreadable: write 1e-384
        mant = format(d.scaleb(-exp).quantize(Decimal(1).scaleb(1 - digits)), "f")
        return f"{mant.rstrip('0').rstrip('.') if '.' in mant else mant}e{exp}"
    q = Decimal(1).scaleb(exp - digits + 1)
    s = format(d.quantize(q), "f")
    s = s.rstrip("0").rstrip(".") if "." in s else s
    return s


# ---------------------------------------------------------------- date and time (§6.2)

MONTHS = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
]
# Full names first, then the short forms ("25 dec 2026", "Sept. 3, 2026").
_MON = "|".join(MONTHS) + r"|(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?"
_D_MONTH_Y = re.compile(rf"\b(\d{{1,2}})\s+({_MON})\s+(\d{{4}})\b", _W)
_MONTH_D_Y = re.compile(rf"\b({_MON})\s+(\d{{1,2}}),?\s+(\d{{4}})\b", _W)


def _month(name: str) -> int:
    return [m[:3] for m in MONTHS].index(name.lower()[:3]) + 1


_ISO = re.compile(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b")
_DMY = re.compile(r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b")
_UNTIL = re.compile(r"\bhow many days (until|till|to|before|from now (until|to))\b", _W)
_BETWEEN = re.compile(r"\bbetween\b", _W)


def long_date(d: date) -> str:
    return f"{d.day} {MONTHS[d.month - 1].capitalize()} {d.year}"


def find_dates(text: str) -> list[date]:
    found: list[tuple[int, date]] = []

    def add(pos: int, y: int, mo: int, d: int) -> None:
        try:
            found.append((pos, date(y, mo, d)))
        except ValueError:
            pass

    for m in _D_MONTH_Y.finditer(text):
        add(m.start(), int(m.group(3)), _month(m.group(2)), int(m.group(1)))
    for m in _MONTH_D_Y.finditer(text):
        add(m.start(), int(m.group(3)), _month(m.group(1)), int(m.group(2)))
    for m in _ISO.finditer(text):
        add(m.start(), int(m.group(1)), int(m.group(2)), int(m.group(3)))
    for m in _DMY.finditer(text):  # day-first
        add(m.start(), int(m.group(3)), int(m.group(2)), int(m.group(1)))
    seen: list[date] = []
    for _, d in sorted(found, key=lambda x: x[0]):
        if d not in seen:
            seen.append(d)
    return seen


def datetime_results(text: str, now: datetime, tz_name: str) -> list[dict[str, str]]:
    out = [
        {
            "tool": "DATETIME",
            "input": "Current date and time",
            "output": f"{now:%A}, {long_date(now.date())}, {now:%H:%M} ({tz_name})",
        }
    ]
    dates = find_dates(text)
    today = now.date()
    if len(dates) >= 2 and _BETWEEN.search(text):
        a, b = dates[0], dates[1]
        out.append(
            {
                "tool": "DATETIME",
                "input": f"Days between {long_date(a)} and {long_date(b)}",
                "output": str(abs((b - a).days)),
            }
        )
    elif dates and _UNTIL.search(text):
        d = dates[0]
        out.append(
            {
                "tool": "DATETIME",
                "input": f"Days from today ({long_date(today)}) to {long_date(d)}",
                "output": str((d - today).days),
            }
        )
    for d in dates[:2]:
        out.append({"tool": "DATETIME", "input": f"Day of the week for {long_date(d)}", "output": f"{d:%A}"})
    return out


# ---------------------------------------------------------------- unit conversion (ToolResultDto tool UNIT)


@dataclass
class Unit:
    symbol: str
    group: str
    factor: Fraction
    offset: Fraction


def _phrase(word: str) -> str:
    """A word list entry as a pattern: spaces match any run of spaces; a Latin word stands alone."""
    esc = re.escape(word).replace(r"\ ", r"\s+")
    if has_khmer(word) or not word[0].isalnum():
        return esc
    return rf"(?<![\w]){esc}(?![\w])"


def _unit_alt(names: list[str]) -> str:
    """Longest first; a Latin name must not run on into more letters or a slash ("m" in "mph", "km" in "km/h")."""
    parts = []
    for n in sorted(names, key=len, reverse=True):
        esc = re.escape(n).replace(r"\ ", r"\s+")
        parts.append(esc if has_khmer(n[-1]) else rf"{esc}(?![\w/²³])")
    return "|".join(parts)


_UNIT_CACHE: dict[int, tuple[dict[str, Any], dict[str, Unit], re.Pattern[str], re.Pattern[str]]] = {}
_NUM = r"(?P<n>[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)"
_SEP = r"[ \t​]*"


def _units(cfg: dict[str, Any]) -> tuple[dict[str, Unit], re.Pattern[str], re.Pattern[str]]:
    """The unit table and the two shapes, compiled once per rules snapshot (rules/harness.yaml → tools.units)."""
    hit = _UNIT_CACHE.get(id(cfg))
    if hit and hit[0] is cfg:
        return hit[1], hit[2], hit[3]
    units: dict[str, Unit] = {}
    for group, table in (cfg.get("groups") or {}).items():
        for symbol, u in (table or {}).items():
            unit = Unit(str(symbol), str(group), Fraction(str(u.get("factor", 1))), Fraction(str(u.get("offset", 0))))
            for name in [str(symbol), *(str(x) for x in u.get("names") or [])]:
                units.setdefault(" ".join(name.split()).casefold(), unit)
    alt = _unit_alt(list(units))

    def words(key: str) -> str:
        return "|".join(_phrase(str(x)) for x in sorted((str(y) for y in cfg.get(key) or []), key=len, reverse=True))

    direct = re.compile(
        rf"(?<![\w.]){_NUM}{_SEP}(?P<from>{alt}){_SEP}(?:{words('connectors')}){_SEP}(?P<to>{alt})", re.IGNORECASE
    )
    how = re.compile(
        rf"(?:{words('howManyLead')}){_SEP}(?P<to>{alt}){_SEP}(?:(?:{words('howManyJoin')}){_SEP})*"
        rf"(?:{_NUM}|(?P<one>an?|one)\b){_SEP}(?P<from>{alt})",  # "how many seconds in a day" = in 1 day
        re.IGNORECASE,
    )
    if len(_UNIT_CACHE) > 8:
        _UNIT_CACHE.clear()
    _UNIT_CACHE[id(cfg)] = (cfg, units, direct, how)
    return units, direct, how


def convert(n: Fraction, a: Unit, b: Unit) -> Fraction:
    """Through the base unit: base = n × factor + offset."""
    return (n * a.factor + a.offset - b.offset) / b.factor


def find_conversions(text: str, cfg: dict[str, Any] | None) -> list[dict[str, str]]:
    """ToolResultDto[] {tool:'UNIT', input:'5 mi', output:'8.04672 km'}: both units known and of one group."""
    if not cfg or not cfg.get("groups"):
        return []
    units, direct, how = _units(cfg)
    plain = to_ascii(text)  # one character for one
    digits = int(cfg.get("significantDigits", 6))
    out: list[dict[str, str]] = []
    seen: set[tuple[str, str, str]] = set()
    for m in sorted([*direct.finditer(plain), *how.finditer(plain)], key=lambda x: x.start()):
        a = units.get(" ".join(m.group("from").split()).casefold())
        b = units.get(" ".join(m.group("to").split()).casefold())
        if a is None or b is None or a.group != b.group or a.symbol == b.symbol:
            continue
        raw = (m.group("n") or "1").replace(",", "").replace("−", "-")
        key = (raw, a.symbol, b.symbol)
        if key in seen:
            continue
        seen.add(key)
        value = convert(Fraction(raw), a, b)
        out.append({"tool": "UNIT", "input": f"{raw} {a.symbol}", "output": f"{fmt(value, digits)} {b.symbol}"})
        if len(out) >= int(cfg.get("maxConversions", 3)):
            break
    return out


def line(t: dict[str, str]) -> str:
    """The TOOL RESULTS line (§7.7)."""
    if t["tool"] in ("CALCULATOR", "UNIT"):
        return f"{t['input']} = {t['output']}"
    return f"{t['input']}: {t['output']}"


def run_tools(original: str, model_input: str, intents: list[str], now: datetime, tz_name: str, cfg: dict[str, Any]):
    """P8: ToolResultDto[] for the turn (MATH and DATETIME intents)."""
    results: list[dict[str, str]] = []
    if "MATH" in intents:
        # A Khmer question is read as typed first: the KM → EN pivot loses numbers and operator words.
        first, second = (original, model_input) if has_khmer(original) else (model_input, original)
        calcs = find_expressions(first, cfg["calculator"])
        if not calcs and second != first:
            calcs = find_expressions(second, cfg["calculator"])
        results += [{"tool": "CALCULATOR", "input": c.display, "output": c.result} for c in calcs]
        conv = find_conversions(first, cfg.get("units"))
        if not conv and second != first:
            conv = find_conversions(second, cfg.get("units"))
        results += conv
    if "DATETIME" in intents:
        results += datetime_results(model_input, now, tz_name)
    return results


def has_math(original: str, model_input: str, cfg: dict[str, Any]) -> bool:
    first, second = (original, model_input) if has_khmer(original) else (model_input, original)
    return bool(
        find_expressions(first, cfg["calculator"])
        or find_expressions(second, cfg["calculator"])
        or find_conversions(first, cfg.get("units"))
        or find_conversions(second, cfg.get("units"))
    )


def calculation_only(original: str, tools: list[dict[str, Any]], harness: dict[str, Any]) -> bool:
    """The message is nothing but a calculation the calculator answered: no word is left after removing each
    expression the user wrote, `web.skip.mathFillerWords` and the calculator's cue and filler words."""
    calcs = [t for t in tools if t.get("tool") == "CALCULATOR" and re.fullmatch(r"-?\d+(\.\d+)?", str(t.get("output")))]
    if not calcs:
        return False
    rest = original
    for t in calcs:
        rest = rest.replace(str(t["input"]), " ")
    ccfg = harness.get("tools", {}).get("calculator") or {}
    for w in sorted([*(ccfg.get("cues") or []), *(ccfg.get("fillerWords") or [])], key=len, reverse=True):
        rest = rest.replace(str(w), " ")  # Khmer is written without spaces between words
    filler = {str(w).lower() for w in ((harness.get("web") or {}).get("skip") or {}).get("mathFillerWords") or []}
    return not [w for w in re.findall(r"[^\W\d_]+", rest.lower()) if w not in filler]


def khmer_answer(tools: list[dict[str, Any]], template: str) -> str:
    """The Khmer answer of a calculation-only turn, built by code from the user's own expression and the result
    (tools.calculator.khmerAnswer): NLLB turned "multiply" into "fill"."""
    out = []
    for t in tools:
        if t.get("tool") == "CALCULATOR" and re.fullmatch(r"-?\d+(\.\d+)?", str(t.get("output"))):
            result = str(t["output"]).translate(ASCII_TO_KHMER)
            out.append(template.replace("{input}", str(t["input"])).replace("{result}", result))
    return "\n\n".join(out)


def plain_calculation(text: str) -> str:
    """A calculation-only answer is one or two plain sentences: heading lines are removed (code is not touched)."""
    lines, out, fence = text.split("\n"), [], False
    for ln in lines:
        if ln.lstrip().startswith(("```", "~~~")):
            fence = not fence
        if not fence and re.match(r"\s*#{1,6}\s", ln):
            continue
        out.append(ln)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def _checked_number(t: dict[str, Any]) -> str | None:
    """The number F12 looks for: a numeric CALCULATOR output, or the number part of a UNIT output ("8.04672 km")."""
    out = str(t.get("output") or "")
    if t.get("tool") == "UNIT":
        out = out.split(" ", 1)[0]
    elif t.get("tool") != "CALCULATOR":
        return None
    return out if re.fullmatch(r"-?\d+(\.\d+)?", out) else None


def enforce_calculator(text: str, tools: list[dict[str, Any]]) -> str:
    """F12: append the exact result when the answer does not contain it (Khmer digits count as digits)."""
    plain = re.sub(r"(?<=\d)[,  ](?=\d{3}\b)", "", to_ascii(text))
    missing = [
        t
        for t in tools
        if (num := _checked_number(t)) is not None and not re.search(rf"(?<![\d.]){re.escape(num)}(?![\d])", plain)
    ]
    for t in missing:
        text = f"{text.rstrip()}\n\n**Exact result:** {t['input']} = {t['output']}"
    return text
