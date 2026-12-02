"""House style (HARNESS.md §9.3) and requested format (§9.4): the same answer has the same shape for every model."""

from __future__ import annotations

import asyncio
import random
import re
import time

import pytest

from app.harness import answer_format, style
from app.harness.finalize import _clean, finalize
from app.harness.reasoning import StreamReasoningFilter, strip_reasoning


@pytest.fixture(scope="module")
def cfg(rules):
    return rules.harness["style"]


def restyle(rules, text: str) -> str:
    return style.restyle(text, rules.harness["style"], rules.patterns)


# ------------------------------------------------------------------------------------------------ one shape


def test_two_models_same_answer_same_markdown(rules):
    """The same content written the way llama3.2 and qwen3.5 write it comes out identical."""
    llama = (
        "**Causes**\n"
        "*   **Taxes**: Heavy taxes drained money.\n"
        "*   **Invasions**: Tribes pressed on the borders.\n\n"
        "**Result**\n"
        "The empire fell in 476 CE.\n\n"
        "I hope this helps! Let me know if you have any questions."
    )
    qwen = (
        "### Causes\n\n"
        "- **Taxes:** Heavy taxes drained money.\n\n"
        "- **Invasions:** Tribes pressed on the borders.\n\n"
        "### Result\n\n"
        "The empire fell in 476 CE."
    )
    assert restyle(rules, llama) == restyle(rules, qwen)
    assert restyle(rules, llama) == (
        "## Causes\n\n"
        "- **Taxes:** Heavy taxes drained money.\n"
        "- **Invasions:** Tribes pressed on the borders.\n\n"
        "## Result\n\n"
        "The empire fell in 476 CE."
    )


@pytest.mark.parametrize("marker", ["*", "+", "•", "●", "–", "*  ", "-   "])
def test_every_bullet_marker_becomes_a_dash(rules, marker):
    assert restyle(rules, f"Fruits:\n{marker} apple\n{marker} pear") == "Fruits:\n\n- apple\n- pear"


def test_numbered_lists_are_renumbered_and_keep_their_start(rules):
    assert restyle(rules, "1) one\n1) two\n1) three") == "1. one\n2. two\n3. three"
    assert restyle(rules, "(1) one\n(2) two") == "1. one\n2. two"
    assert restyle(rules, "3. three\n4. four") == "3. three\n4. four"


def test_nested_lists_get_standard_indentation(rules):
    text = "1. **Step**: do it\n    * detail a\n    * detail b\n\n2. **Next**: done\n\t+ deep"
    assert restyle(rules, text) == ("1. **Step:** do it\n   - detail a\n   - detail b\n2. **Next:** done\n   - deep")
    three = "- a\n  - b\n    - c\n- d"
    assert restyle(rules, three) == three


def test_loose_lists_become_tight(rules):
    assert restyle(rules, "- a\n\n- b\n\n- c") == "- a\n- b\n- c"


def test_continuation_paragraph_stays_in_its_item(rules):
    text = "*   First point.\n\n    More about the first point.\n*   Second point."
    assert restyle(rules, text) == "- First point.\n\n  More about the first point.\n- Second point."


def test_headings_are_ranked_from_two(rules):
    text = "Intro sentence.\n\n# Big\ntext\n### Small\ntext\n#### Smaller\ntext"
    out = restyle(rules, text)
    assert "## Big" in out and "### Small" in out and "### Smaller" in out and "####" not in out
    assert restyle(rules, "Intro.\n\n##Tight heading\nbody") == "Intro.\n\n## Tight heading\n\nbody"
    assert restyle(rules, "Intro.\n\n### **Formula:** ###\na = b") == "Intro.\n\n## Formula\n\na = b"


def test_setext_heading_and_separator_lines(rules):
    assert restyle(rules, "Intro.\n\nCauses\n------\nMany.\n\nEffects\n-------\nFew.") == (
        "Intro.\n\n## Causes\n\nMany.\n\n## Effects\n\nFew."
    )
    # a long sentence followed by --- is a separator, not a heading: the line is removed
    text = "This is a complete sentence that ends with a period and is fairly long.\n---\nNext part."
    assert restyle(rules, text) == (
        "This is a complete sentence that ends with a period and is fairly long.\n\nNext part."
    )
    assert restyle(rules, "One.\n\n***\n\nTwo.") == "One.\n\nTwo."


def test_title_line_is_dropped(rules):
    assert restyle(rules, "# Photosynthesis\n\nPlants make food from light.") == "Plants make food from light."
    assert restyle(rules, "**The Water Cycle**\n\n### Evaporation\nWater rises.\n\n### Rain\nWater falls.") == (
        "## Evaporation\n\nWater rises.\n\n## Rain\n\nWater falls."
    )
    # several headings of the same level at the top are sections, not a title
    assert restyle(rules, "## A\none\n## B\ntwo").startswith("## A")
    assert restyle(rules, "## Overview\n\nOnly one section.") == "## Overview\n\nOnly one section."


def test_a_first_line_that_may_be_the_answer_is_never_dropped(rules):
    """Removing a title must not remove the answer when a model writes the answer in bold or as a heading."""
    for first in [
        "**Paris is the capital of France**",
        "**Yes**",
        "**Paris**",
        "**Final Answer: 42**",
        "**រុក្ខជាតិធ្វើអាហារ**",
        "# Paris is the capital of France",
    ]:
        words = re.sub(r"[#*]", "", first).strip()
        for rest in ["\n\nIt has been since 987.", "\n\n## Details\n\nSince 987.\n\n## More\n\nText."]:
            assert words in restyle(rules, first + rest), (first, rest)


def test_bold_line_is_a_heading_only_when_it_is_a_label(rules):
    assert restyle(rules, "Intro.\n\n**What is a vaccine?**\nA vaccine trains the body.\n\n**How?**\nSlowly.") == (
        "Intro.\n\n## What is a vaccine?\n\nA vaccine trains the body.\n\n## How?\n\nSlowly."
    )
    assert restyle(rules, "**Example:**\nLet's say x is 2.") == "**Example:**  \nLet's say x is 2."
    assert restyle(rules, "**x = 4**\n\nBecause 2x = 8.") == "**x = 4**\n\nBecause 2x = 8."
    assert restyle(rules, "**Remember this.**\n\nIt matters.") == "**Remember this.**\n\nIt matters."
    assert restyle(rules, "It is true.\n\n**Yes**") == "It is true.\n\n**Yes**"
    steps = "Plug in the radius:\n\n**A = π(3)²**\n**A ≈ 28.27**\n**Area in units**\n\nDone."
    assert "#" not in restyle(rules, steps)
    underlined = "**Mitosis vs Meiosis**\n=====================\n\n| a | b |\n|---|---|\n| 1 | 2 |"
    assert restyle(rules, underlined) == "## Mitosis vs Meiosis\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"


def test_label_colon_goes_inside_the_emphasis(rules):
    assert restyle(rules, "- **Time Scale**: weather is short") == "- **Time Scale:** weather is short"
    assert restyle(rules, "*Example*: a cold front") == "*Example:* a cold front"
    assert restyle(rules, "- **Speed** - how fast it moves") == "- **Speed:** how fast it moves"
    assert restyle(rules, "__Key__ idea") == "**Key** idea"
    assert restyle(rules, "**Label: never closed") == "Label: never closed"
    assert restyle(rules, "In Python, 2 ** 3 is 8.") == "In Python, 2 ** 3 is 8."


def test_separate_lines_stay_separate(rules):
    """Markdown joins single newlines; formula steps written on their own lines must not merge."""
    assert restyle(rules, "a² + b² = c²\n3² + 4² = c²\n25 = c²") == "a² + b² = c²  \n3² + 4² = c²  \n25 = c²"
    wrapped = (
        "This paragraph was wrapped by the model at a fixed width so its lines\n"
        "are all about the same length and none of them ends with a full stop\n"
        "until the very last one which closes the whole paragraph properly."
    )
    assert "  \n" not in restyle(rules, wrapped)
    assert restyle(rules, "- Plug in the values:\nx = 5") == "- Plug in the values:  \n  x = 5"


def test_tables_are_normalized(rules):
    text = "Here:\n|**Feature**|**Mitosis**|\n|:--|--:|\n|Cells|2|\nAfter."
    assert restyle(rules, text) == "Here:\n\n| Feature | Mitosis |\n| :--- | ---: |\n| Cells | 2 |\n\nAfter."
    assert restyle(rules, "| a | b |\n| 1 | 2 |") == "| a | b |\n| --- | --- |\n| 1 | 2 |"
    assert restyle(rules, "A | B\n---|---\n1 | 2\n\nEnd.") == "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nEnd."
    assert restyle(rules, "Use a | b in shell.\nNext line.") == "Use a | b in shell.  \nNext line."


def test_code_is_never_changed(rules):
    code = "```Python\nx = a**2 * b__c__\n# $x^2$ and * not a bullet\n\n    indented   \n```"
    out = restyle(rules, "Example:\n" + code + "\nUse `x^2` and `$y$` and `CO2`.")
    assert "x = a**2 * b__c__\n# $x^2$ and * not a bullet\n\n    indented\n```" in out
    assert out.startswith("Example:\n\n```python\n")
    assert out.endswith("Use `x^2` and `$y$` and `CO2`.")
    assert restyle(rules, "~~~js\nlet a = 1\n~~~") == "```js\nlet a = 1\n```"
    assert restyle(rules, "````md\n```py\nx\n```\n````") == "````md\n```py\nx\n```\n````"


def test_code_block_inside_a_numbered_list(rules):
    text = "1. Install:\n   ```bash\n   pip install x\n   ```\n2. Run:\n```bash\nx run\n```\n3. Done"
    out = restyle(rules, text)
    assert out == ("1. Install:\n\n   ```bash\n   pip install x\n   ```\n2. Run:\n\n```bash\nx run\n```\n\n3. Done")
    wide = "*   Install:\n    ```bash\n    pip install x\n    ```"
    assert restyle(rules, wide) == "- Install:\n\n  ```bash\n  pip install x\n  ```"


# ------------------------------------------------------------------------------------------------------ maths


@pytest.mark.parametrize(
    ("tex", "plain"),
    [
        (r"x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}", "x = (-b ± √(b² - 4ac)) / (2a)"),
        (r"\frac{1}{2}", "1/2"),
        (r"\frac{5+1}{2} = 3", "(5+1) / 2 = 3"),
        (r"a^2 + b^2 = c^2", "a² + b² = c²"),
        (r"3^2 + 4^2 = c^2 \rightarrow 9 + 16 = 25", "3² + 4² = c² → 9 + 16 = 25"),
        (r"90^\circ", "90°"),
        (r"CO_2", "CO₂"),
        (r"x_1 \neq x_{2}", "x₁ ≠ x₂"),
        (r"10^{-3} \times 2 \cdot 3", "10⁻³ × 2 · 3"),
        (r"\sqrt[3]{27} = 3", "∛27 = 3"),
        (r"e^{x+y}", "e^(x+y)"),
        (r"\text{speed} = \frac{\text{distance}}{\text{time}}", "speed = (distance) / (time)"),
        (r"\boxed{x = 4}", "x = 4"),
        (r"\alpha + \beta \leq \pi", "α + β ≤ π"),
        (r"Meiosis\ I", "Meiosis I"),
        (r"\left( \frac{a}{b} \right)^2", "( a/b )²"),
        (r"\sin \theta \approx 0.5", "sin θ ≈ 0.5"),
        (r"50\%", "50%"),
    ],
)
def test_tex_to_text(tex, plain):
    assert style.tex_to_text(tex) == plain


def test_latex_in_an_answer_becomes_text(rules):
    text = (
        "The formula for $ax^2 + bx + c = 0$ is:\n"
        "$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$\n"
        "- **Plug in**: use $a=1$\n"
        "  $$x = \\frac{5}{2}$$\n"
        "- Inline \\(y^2\\) and display \\[ z = 1 \\] here."
    )
    assert restyle(rules, text) == (
        "The formula for ax² + bx + c = 0 is:  \n"
        "x = (-b ± √(b² - 4ac)) / (2a)\n\n"
        "- **Plug in:** use a=1  \n"
        "  x = 5/2\n"
        "- Inline y² and display  \n"
        "  z = 1  \n"
        "  here."
    )


def test_money_is_not_maths(rules):
    for text in ["It costs $5 and $10 today.", "Pay $5 or 10$ later.", "From $5 + tax to $10.", "Price: $20"]:
        assert restyle(rules, text) == text


def test_plain_powers_and_chemistry(rules):
    assert restyle(rules, "Solve x^2 - 5x + 6 = 0 and 2^10 and (-5)^2.") == "Solve x² - 5x + 6 = 0 and 2¹⁰ and (-5)²."
    assert restyle(rules, "Plants turn CO2 and H2O into O2.") == "Plants turn CO₂ and H₂O into O₂."
    assert restyle(rules, "B2B sales, MP3 files and the CO2e unit.") == "B2B sales, MP3 files and the CO2e unit."


# ------------------------------------------------------------------------------------------ opener and sign-off


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("Sure! Here's how it works.", "Here's how it works."),
        ("Certainly, the Sun is a star.", "The Sun is a star."),
        ("Great question! Of course! Plants need light.", "Plants need light."),
        ("I'd be happy to help! DNA stores genes.", "DNA stores genes."),
        ("As an AI language model, I think water is wet.", "I think water is wet."),
        ("**Answer:** 42 is the result.", "42 is the result."),
        ("Absolutely not. That is a myth.", "Absolutely not. That is a myth."),
        ("Sure.", "Sure."),
        ("Okay", "Okay"),
    ],
)
def test_filler_openers(rules, raw, clean):
    assert restyle(rules, raw) == clean


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("Water boils at 100 °C. I hope this helps!", "Water boils at 100 °C."),
        ("Water boils.\n\nLet me know if you have any questions!", "Water boils."),
        ("It is a table.\n\nNote: If you'd like more information, feel free to ask!", "It is a table."),
        ("Done [1]. Feel free to ask if you need more details.", "Done [1]."),
        ("Paris. Is there anything else I can help you with?", "Paris."),
        ("Use a loop. Happy coding!", "Use a loop."),
        # real questions to the user and ordinary endings stay
        ("That depends. Which chapter do you mean?", "That depends. Which chapter do you mean?"),
        ("History is broad. Is there something specific you'd like to know?",
         "History is broad. Is there something specific you'd like to know?"),
        ("I hope this helps!", "I hope this helps!"),
        ("- one\n- Let me know if you need more.", "- one\n- Let me know if you need more."),
        ("Hi! How can I help you today?", "Hi! How can I help you today?"),
        # advice to turn to someone else is content, never a sign-off
        ("Rest today. If you have a fever, ask a doctor.", "Rest today. If you have a fever, ask a doctor."),
        ("It is hard. If you need help, reach out to a trusted adult.",
         "It is hard. If you need help, reach out to a trusted adult."),
        ("Try again. Feel free to ask your teacher for help.", "Try again. Feel free to ask your teacher for help."),
        ("Pick one. Let me know which topic you want.", "Pick one. Let me know which topic you want."),
        ("Done. Don’t hesitate to ask if anything is unclear!", "Done."),
        ("Done. Let me know!", "Done."),
    ],
)  # fmt: skip
def test_sign_offs(rules, raw, clean):
    assert restyle(rules, raw) == clean


# ------------------------------------------------------------------------------------- cut-off and leaked tokens


def test_cut_off_answer_ends_at_a_whole_sentence():
    text = "First point is done. Second point is done.\n\n- item one is complete.\n- item two was cut in the mid"
    assert style.trim_cut_off(text) == "First point is done. Second point is done.\n\n- item one is complete."
    assert style.trim_cut_off("One sentence. Two sentences. Three sent") == "One sentence. Two sentences."
    assert style.trim_cut_off("A full answer here.\n\n## Next section") == "A full answer here."
    assert style.trim_cut_off("A full answer is given first.\n\nThe steps:") == "A full answer is given first."
    assert style.trim_cut_off("| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4") == "| a | b |\n| --- | --- |\n| 1 | 2 |"
    assert style.trim_cut_off("Complete answer.") == "Complete answer."
    assert style.trim_cut_off("no sentence end at all and it just stops") == "no sentence end at all and it just stops"
    assert style.trim_cut_off("Text.\n\n```py\nx = 1") == "Text.\n\n```py\nx = 1"


def test_leaked_template_tokens_cut_the_answer(rules):
    tokens = rules.harness["style"]["leakTokens"]
    assert style.cut_at_leak("The answer is 4.<|im_end|>\n<|im_start|>user\nmore", tokens) == "The answer is 4."
    assert style.cut_at_leak("<|start_header_id|>The answer is 4.<|eot_id|>", tokens) == "The answer is 4."
    assert style.cut_at_leak("<|im_start|>assistant\nHello there.", tokens) == "Hello there."
    assert style.cut_at_leak("Assistant\nprofessors help.", tokens) == "Assistant\nprofessors help."
    assert style.cut_at_leak("Ends with `</s>` in most models.", tokens) == "Ends with `</s>` in most models."
    assert _clean(rules, "Paris.</s>User: and Rome?", "STOP", "MESSAGE") == "Paris."


def test_reasoning_variants_are_removed():
    assert strip_reasoning("<thinking>plan</thinking>Paris.") == "Paris."
    assert strip_reasoning("[THINK]plan[/THINK]Paris.") == "Paris."
    wrapped = "<|begin_of_thought|>p<|end_of_thought|><|begin_of_solution|>Paris.<|end_of_solution|>"
    assert strip_reasoning(wrapped) == "Paris."
    assert strip_reasoning("I should say Paris.\n</think>\n\nParis.").strip() == "Paris."
    assert strip_reasoning("<answer>Paris.</answer>") == "Paris."
    assert strip_reasoning("Use a < b and c > d.") == "Use a < b and c > d."
    f = StreamReasoningFilter()
    shown = "".join(f.feed(ch) for ch in "<thinking>secret</thinking>Paris.") + f.finish()
    assert shown == "Paris."


# --------------------------------------------------------------------------------------------- requested format


@pytest.mark.parametrize(
    ("question", "expected"),
    [
        ("In one sentence, what is DNA?", {"oneSentence": True}),
        ("Explain gravity in exactly 3 bullet points.", {"bullets": 3, "bulletsExact": True, "items": 3}),
        ("List 5 fruits as a numbered list. No other text.", {"numbered": True, "items": 5, "onlyList": True}),
        ("Describe the Sun in under 40 words.", {"maxWords": 40}),
        ("Is the Earth round? Reply with only yes or no.", {"yesNo": True}),
        ("Compare mitosis and meiosis in a table.", {"table": True}),
        ("Give me 5 tips for studying for exams.", {"items": 5}),
        ("What are the three main causes of World War 1?", {"items": 3}),
        ("Summarize it in two short sentences.", {"sentences": 2}),
        ("Explain photosynthesis in bullet points", {"bullets": True}),
        # nothing special asked
        ("What is photosynthesis?", {}),
        ("What is in the periodic table?", {}),
        ("What is 10 divided by 2?", {}),
        ("Write 2 paragraphs about rain.", {}),
        ("Give me 30 minutes of exercises", {}),
        ("Is a sentence a group of words?", {}),
    ],
)
def test_detect_requested_format(rules, question, expected):
    assert answer_format.detect(question, rules) == expected


def test_hint_lines(rules):
    def hint(q: str) -> str | None:
        return answer_format.hint(answer_format.detect(q, rules), rules)

    assert hint("In one sentence, what is DNA?") == "(Required format: exactly one sentence.)"
    assert hint("Explain gravity in 3 bullet points.") == "(Required format: a list of exactly 3 bullet points.)"
    assert hint("Explain it in bullet points") == "(Required format: a bullet list.)"
    assert hint("Describe the Sun in under 40 words.") == "(Required format: fewer than 40 words in total.)"
    assert hint("What is photosynthesis?") is None


def test_enforce_one_sentence(rules):
    fmt = {"oneSentence": True}
    text = "DNA (e.g. in humans) carries genes [1]. It is a molecule.\n\n- **Why:** it matters."
    assert answer_format.enforce(text, fmt) == "DNA (e.g. in humans) carries genes [1]."
    assert answer_format.enforce("## DNA\n\nDNA carries genes. More.", fmt) == "DNA carries genes."
    assert answer_format.enforce("- DNA carries genes.\n- Second.", fmt) == "DNA carries genes."
    assert answer_format.enforce("Dr. Smith found it in the U.S. in 1990. Later more.", fmt) == (
        "Dr. Smith found it in the U.S. in 1990."
    )
    assert answer_format.enforce("One. Two. Three. Four.", {"sentences": 2}) == "One. Two."


def test_enforce_word_limit_keeps_whole_sentences(rules):
    text = "The Sun is a star. It is very hot and very large indeed. It gives light to Earth."
    out = answer_format.enforce(text, {"maxWords": 14})
    assert out == "The Sun is a star. It is very hot and very large indeed."
    assert answer_format.count_words(out) <= 14
    assert answer_format.enforce(text, {"maxWords": 100}) == text
    listed = "Tips:\n\n- one two three\n- four five six\n- seven eight nine"
    assert answer_format.enforce(listed, {"maxWords": 8}) == "Tips:\n\n- one two three\n- four five six"
    # a first sentence longer than the limit is still the best short answer
    # one sentence over the limit is cut within it (owner QA 2026-12-02: never more words than asked)
    assert answer_format.enforce("One two three four five. Six.", {"maxWords": 3}) == "One two three."


def test_enforce_lists(rules):
    cfg = rules.harness["style"]
    six = "Here:\n\n" + "\n".join(f"- tip {i}" for i in range(1, 7)) + "\n\nGood luck."
    assert answer_format.enforce(six, {"items": 5}, cfg) == (
        "Here:\n\n" + "\n".join(f"- tip {i}" for i in range(1, 6)) + "\n\nGood luck."
    )
    numbered = "1. gravity pulls\n   - detail\n2. mass matters\n3. it bends space\n4. extra"
    assert answer_format.enforce(numbered, {"bullets": 3, "items": 3}, cfg) == (
        "- gravity pulls\n  - detail\n- mass matters\n- it bends space"
    )
    bullets = "Fruits:\n\n- Apple\n  - red\n- Pear"
    assert answer_format.enforce(bullets, {"numbered": True, "onlyList": True}, cfg) == "1. Apple\n   - red\n2. Pear"
    two_lists = "- a\n- b\n\nAlso:\n\n- c\n- d"
    assert answer_format.enforce(two_lists, {"items": 1}, cfg) == two_lists  # ambiguous: left alone


def test_enforce_yes_no(rules):
    assert answer_format.enforce("Yes, the Earth is round because of gravity.", {"yesNo": True}) == "Yes."
    assert answer_format.enforce("**No** - it is not.", {"yesNo": True}) == "No."
    assert answer_format.enforce("It depends on the case.", {"yesNo": True}) == "It depends on the case."


def test_unmet_formats(rules):
    table = "| a | b |\n| --- | --- |\n| 1 | 2 |"
    assert answer_format.unmet(table, {"table": True}, rules) == []
    assert answer_format.unmet("- a: 1\n- b: 2", {"table": True}, rules) == ["a Markdown table"]
    wanted = {"bullets": 3, "items": 3}
    assert answer_format.unmet("Just prose.", wanted, rules) == ["a list of exactly 3 bullet points"]
    assert answer_format.unmet("- a\n- b", {"items": 5}, rules) == ["a list of exactly 5 items"]
    assert answer_format.unmet("- a\n- b", {"items": 2}, rules) == []
    assert answer_format.unmet("Apple, pear and plum.", {"items": 3}, rules) == []
    assert answer_format.unmet("anything", {}, rules) == []


# ------------------------------------------------------------------------------------------- through finalize


def _finalize(content: str, fmt: dict, attempt: int = 1, finish: str = "STOP", profile: str = "STANDARD") -> dict:
    req = {
        "task": "MESSAGE",
        "attempt": attempt,
        "user": {"guardProfile": profile, "outputLanguage": "EN"},
        "provider": {"kind": "HOST"},
        "context": {"pipeline": "CHAT", "modelInput": "question", "answerFormat": fmt, "sources": [], "tools": []},
        "output": {"content": content, "finishReason": finish},
    }
    return asyncio.run(finalize(req))


def test_finalize_returns_house_style_and_enforced_format():
    res = _finalize("Sure! DNA carries genes. It is long.\n\n* **Why**: it matters\n\nI hope this helps!", {})
    assert res["status"] == "COMPLETED"
    assert res["content"] == "DNA carries genes. It is long.\n\n- **Why:** it matters"
    res = _finalize("DNA carries genes. It is long.\n\n* more", {"oneSentence": True})
    assert res["content"] == "DNA carries genes."


def test_finalize_asks_once_for_a_missing_table():
    first = _finalize("- **Cells:** mitosis makes 2; meiosis makes 4", {"table": True})
    assert first["status"] == "SCHEMA_INVALID" and first["attemptsLeft"] == 1
    assert "a Markdown table" in first["repairMessages"][-1]["content"]
    assert first["repairMessages"][0]["role"] == "assistant"
    second = _finalize("- **Cells:** mitosis makes 2; meiosis makes 4", {"table": True}, attempt=2)
    assert second["status"] == "COMPLETED"  # the second answer is kept whatever it looks like
    ok = _finalize("| Cells | 2 | 4 |\n|---|---|---|\n| a | b | c |", {"table": True})
    assert ok["status"] == "COMPLETED" and ok["content"].startswith("| Cells | 2 | 4 |\n| --- |")


def test_finalize_cut_off_answer():
    res = _finalize("The Sun is a star. It is hot. It gives li", {}, finish="LENGTH")
    assert res["content"] == "The Sun is a star. It is hot."


def test_lesson_headings_survive_restyle(rules):
    lesson = (
        "# Photosynthesis\n\n**Overview**\nPlants make food.\n\n### Key ideas\n* light\n\n"
        "**Worked example**\nA leaf.\n\n## Check yourself\n1) Why?"
    )
    from app.harness import structured

    out = structured.fix_headings(_clean(rules, lesson, "STOP", "LEARN_STEP"))  # as finalize does (§11.3)
    assert structured.missing_headings(out) == []
    for h in ("## Overview", "## Key ideas", "## Worked example", "## Check yourself"):
        assert re.search(rf"(?m)^{re.escape(h)}$", out), out
    assert "# Photosynthesis" not in out


def test_json_and_titles_are_not_restyled(rules):
    raw = '{"questions": [{"question": "* What is $x^2$?"}]}'
    assert _clean(rules, raw, "STOP", "QUIZ") == raw
    assert _clean(rules, "**My Title**", "STOP", "TITLE") == "**My Title**"


# ------------------------------------------------------------------------------------------------- properties

_PIECES = [
    "# Title", "## Section", "### Sub:", "**Bold line**", "**Label:** text here.", "plain sentence here.",
    "* bullet one", "- bullet two", "+ bullet three", "  * nested", "    - deeper", "1. first", "2) second",
    "   continuation text", "", "", "```py", "```", "code = x**2", "| a | b |", "|---|---|", "| 1 | 2 |",
    "$x^2 + y_1$", "$$\\frac{a}{b}$$", "x = 5", "> quote", "---", "===", "I hope this helps!", "Sure! ok.",
    "\ttabbed text", "*Example*: one", "Text with `code $x$` inside.", "ខ្មែរ អក្សរ។", "•  dot bullet",
    "Let me know if you need more.", "a^2 + b^2", "CO2 and H2O", "**unclosed bold",
]  # fmt: skip


def test_restyle_is_idempotent_and_keeps_the_words(rules):
    rng = random.Random(20261118)  # noqa: S311 — test data, not security
    for _ in range(3000):
        text = "\n".join(rng.choice(_PIECES) for _ in range(rng.randint(1, 14)))
        once = restyle(rules, text)
        assert restyle(rules, once) == once, repr(text)
        assert once == once.strip(), repr(text)
        if "```" not in once:
            assert "\n\n\n" not in once, repr(text)


def test_restyle_never_loses_content_words(rules):
    """Only markers, filler and LaTeX syntax may go: every ordinary word of the answer is still there."""
    rng = random.Random(7)  # noqa: S311 — test data, not security
    words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet"]
    shapes = ["* {w} {w}", "1) {w}", "## {w}", "**{w}**", "{w} {w}.", "  - {w}", "| {w} | {w} |", "**{w}**: {w}", ""]
    for _ in range(1500):
        lines = []
        used: list[str] = []
        for _ in range(rng.randint(2, 10)):
            shape = rng.choice(shapes)
            while "{w}" in shape:
                w = rng.choice(words) + str(rng.randint(100, 999))
                used.append(w)
                shape = shape.replace("{w}", w, 1)
            lines.append(shape)
        text = "\n".join(lines)
        out = style.restyle(text, {**rules.harness["style"], "dropTitle": False}, rules.patterns)
        missing = [w for w in used if w not in out]
        assert not missing, (text, out, missing)


def test_restyle_is_fast_on_hostile_input(rules):
    for text in ["$" * 5000, "*" * 5000, "\\frac{" * 2000, "- " * 3000, "|" * 4000, "#" * 5000, " " * 6000 + "x",
                 "**a** " * 2000, "`" * 3001, "$x$" * 2000, "\n".join(["- a"] * 3000)]:  # fmt: skip
        t = time.monotonic()
        restyle(rules, text)
        assert time.monotonic() - t < 2.0, text[:20]


@pytest.mark.parametrize(
    ("text", "want"),
    [
        ("## False\n\nThe Great Wall is not visible from space [1].\n\n## Why\n\nIt is narrow [1].",
         "False. The Great Wall is not visible from space [1].\n\n## Why\n\nIt is narrow [1]."),
        ("### **Yes**\n\n- Water boils at 100 °C [1].", "Yes.\n\n- Water boils at 100 °C [1]."),
        ("## Verdict: false\nIt is a myth [2].", "False. It is a myth [2]."),
        ("## How it works\n\nText.", "## How it works\n\nText."),
    ],
)  # fmt: skip
def test_a_verdict_is_never_the_opening_heading(text, want):
    from app.state import rules

    r = rules()
    assert style.restyle(text, r.harness["style"], r.patterns) == want
