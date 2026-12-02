"""The page-or-chat rule (rules/harness.yaml → pages.intent, app/harness/pages.decide).

One rule: an essay, report, assignment, study notes, article, CV or cover letter opens a page; an email, a message
or a short letter stays in the chat. A labelled fixture over ai-service/calibration/everyday.json (the file itself is
the web-behaviour set and is not edited) and phrase tables in English and Khmer. Khmer phrases: KM, for a native
read.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.harness import answer_format, pages
from app.harness.normalize import normalize

EVERYDAY = Path(__file__).resolve().parent.parent / "calibration" / "everyday.json"

# Labelled by the manager (2026-12-02): these open a page …
MUST_OPEN = {"ev-267", "ev-402", "ev-378", "ev-240", "ev-241"}
# … these must not (questions about writing, short pieces, an email, a poem, a story, a bare word) …
MUST_NOT = {
    "ev-236",
    "ev-191",
    "ev-226",
    "ev-227",
    "ev-244",
    "ev-246",
    "ev-248",
    "ev-259",
    "ev-260",
    "ev-287",
    "ev-238",
}
# … and every other everyday message stays in the chat.


def _decide(rules, text: str, english: str | None = None, follow_up: str | None = None) -> pages.Intent:
    t = normalize(text, rules.guardrails)
    e = normalize(english, rules.guardrails) if english else t
    return pages.decide(t, e, rules, follow_up_topic=follow_up, wanted_format=answer_format.detect(e, rules))


def test_everyday_fixture_both_ways(rules):
    items = json.loads(EVERYDAY.read_text("utf-8"))
    ids = {x["id"] for x in items}
    assert MUST_OPEN <= ids and MUST_NOT <= ids
    opened = {x["id"] for x in items if _decide(rules, x["text"]).open}
    assert opened == MUST_OPEN  # nothing else of the 405 messages opens a page
    assert not opened & MUST_NOT


@pytest.mark.parametrize(
    ("eid", "kind", "topic"),
    [
        ("ev-267", "ESSAY", "history of cambodia"),
        ("ev-402", "ESSAY", "climate change"),
        ("ev-378", "REPORT", "deforestation"),
        ("ev-240", "CV", ""),
        ("ev-241", "LETTER", "junior web developer job"),
    ],
)
def test_everyday_opens_have_kind_and_topic(rules, eid, kind, topic):
    text = next(x["text"] for x in json.loads(EVERYDAY.read_text("utf-8")) if x["id"] == eid)
    i = _decide(rules, text)
    assert (i.open, i.kind, i.topic) == (True, kind, topic)


OPEN_EN = [
    "write me an essay about climate change",
    "write an essay on the causes of World War I",
    "can you write a report about renewable energy in Cambodia",
    "please write a 1000 word essay about social media addiction",
    "write a research paper on artificial intelligence in education",
    "draft a cover letter for a marketing internship",
    "write a cover letter for a junior accountant position",
    "help me write a cover letter for a nursing job",
    "write my cv",
    "make me a resume for a software developer job",
    "create a CV for a fresh graduate in business",
    "write a resume for me",
    "write study notes on photosynthesis",
    "make notes on the French Revolution",
    "prepare revision notes about the water cycle",
    "write lecture notes on supply and demand",
    "write an article about the benefits of reading",
    "write a blog post about traveling in Siem Reap",
    "compose an essay about friendship",
    "write an argumentative essay on school uniforms",
    "write a persuasive essay about banning plastic bags",
    "write a lab report on the effect of temperature on enzymes",
    "write a book report on To Kill a Mockingbird",
    "write a term paper about the Khmer Empire",
    "do my assignment on global warming",
    "write my assignment about the history of the internet",
    "prepare a report on the tourism industry in Cambodia",
    "produce a report about water pollution in the Mekong",
    "write an 800-word essay on the importance of education",
    "write a 3 page report about deforestation",
    "write me a detailed essay about the Angkor empire",
    "could you write an article about healthy eating",
    "would you write a report about online learning",
    "write an essay about why students should learn coding",
    "write an essay on how technology changed communication",
    "put together a report on youth unemployment",
    "generate an essay about the role of women in society",
    "write a motivation letter for a scholarship application",
    "write a letter of motivation for a master's program",
    "write a job application letter for a sales assistant role",
    "write a report about the effects of caffeine",
    "write a 2000 word essay on climate change and agriculture",
    "make a report about electric cars",
    "create study notes about the human digestive system",
    "write class notes on Newton's laws",
    "write an essay comparing cats and dogs",
    "write an essay about my hometown Battambang",
    "write a curriculum vitae for a teaching job",
    "write a résumé for a hotel receptionist",
    "write an expository essay on the water crisis",
    "write a report regarding air quality in Phnom Penh",
    "write an article on the future of electric motorbikes",
    "type up a report about our school trip to Kampot",
    "write an essay discussing the pros and cons of homework",
    "write a report covering the history of rice farming",
    "draft an essay about the impact of tourism on Angkor",
    "write a 5-page research paper on renewable energy",
    "write an essay of 1500 words about poverty",
    "write me a cover letter",
    "write a school report on volcanoes",
    "Write a climate change essay",
    "Please do my assignment about the Mekong river, it's due Monday",
]

OPEN_KM = [
    "សរសេរតែងសេចក្តីអំពីគ្រួសាររបស់ខ្ញុំ",
    "ជួយសរសេររបាយការណ៍មួយអំពីការប្រែប្រួលអាកាសធាតុ",
    "សូមសរសេរអត្ថបទអំពីប្រាសាទអង្គរវត្ត",
    "សរសេរប្រវត្តិរូបឱ្យខ្ញុំ",
    "ជួយសរសេរលិខិតអមពាក្យសុំការងារជាអ្នកគណនេយ្យ",
    "រៀបចំរបាយការណ៍ស្តីពីទឹកជំនន់នៅកម្ពុជា",
    "តែងសេចក្តីអំពីសារៈសំខាន់នៃការអប់រំ",
    "ធ្វើកិច្ចការស្រាវជ្រាវអំពីព្រៃឈើ",
    "សរសេរកំណត់ត្រាសិក្សាអំពីរស្មីសំយោគ",
    "ជួយសរសេរ essay មួយអំពីបរិស្ថាន",
    "សរសេរ report អំពីការធ្វើដំណើរទៅសៀមរាប",
    "សូមជួយរៀបចំ CV ឱ្យខ្ញុំផង",
    "សរសេរនិក្ខេបបទអំពីសេដ្ឋកិច្ចកម្ពុជា",
    "សរសេរអត្ថបទស្តីពីការអានសៀវភៅ",
    "ជួយសរសេរពាក្យសុំការងារជាគ្រូបង្រៀន",
    "សរសេររបាយការណ៍អំពីការប្រើប្រាស់ទូរស័ព្ទរបស់សិស្ស",
    "សរសេរអត្ថាធិប្បាយអំពីរឿងទុំទាវ",
    "សរសេរតែងសេចក្ដីស្តីពីមិត្តភាព",
    "ជួយរៀបចំរបាយការណ៍ប្រចាំខែអំពីការលក់",
    "សរសេរអត្ថបទមួយអំពីទេសចរណ៍នៅកម្ពុជា",
    "សរសេរប្រវត្តិរូបសម្រាប់ការងារផ្នែក IT",
    "ធ្វើរបាយការណ៍អំពីការបំពុលទឹក",
    "សរសេរ assignment អំពីការកាប់បំផ្លាញព្រៃឈើ",
    "ជួយសរសេរកំណត់ចំណាំមេរៀនអំពីប្រវត្តិសាស្ត្រខ្មែរ",
    "សូមសរសេរតែងសេចក្តីអំពីម្តាយរបស់ខ្ញុំ ១០០០ពាក្យ",
    "សរសេររបាយការណ៍ ៣ទំព័រ អំពីថាមពលព្រះអាទិត្យ",
    "ជួយធ្វើកិច្ចការស្រាវជ្រាវស្តីពីការប្រើប្រាស់បណ្តាញសង្គម",
    "សរសេរលិខិតអមពាក្យសុំការងារ",
    "សរសេរអត្ថបទ blog អំពីម្ហូបខ្មែរ",
    "ជួយសរសេររបាយការណ៍ពីដំណើរទស្សនកិច្ចសិក្សា",
    "រៀបចំកំណត់ត្រាសិក្សាអំពីគីមីវិទ្យា",
    "សរសេរ CV ជាភាសាអង់គ្លេសឱ្យខ្ញុំ",
]

NEVER_EN = [
    "how do I write an essay",
    "how to write a cv with no experience",
    "what is a good structure for a report",
    "tips for writing a cover letter",
    "give me a title for my essay about plastic pollution",
    "write a summary of the report",
    "write a short essay about my family",
    "write a brief report about the meeting",
    "write an essay about my family in 150 words",
    "write a 200 word essay on pollution",
    "write an essay in one sentence",
    "write a paragraph about social media",
    "write an email to my teacher",
    "write a message to my friend",
    "write a short letter to my landlord",
    "write a letter to my mom",
    "write a poem about rain",
    "write a story about a clever rabbit",
    "write a speech for teachers day",
    "check my essay for grammar",
    "proofread this report",
    "fix my cv",
    "improve this cover letter for me",
    "summarize this article",
    "translate my essay into Khmer",
    "rewrite this paragraph",
    "write a python script to sort a list",
    "write code for a login page",
    "make slides about global warming",
    "make a quiz about the solar system",
    "make a powerpoint from my report about rice",
    "draw a picture of a cat",
    "write an essay here in chat",
    "write a report in this chat",
    "just write the essay about rice, no page",
    "write it here: a cover letter for a bank job",
    "i need to write an essay about climate change",
    "I have to write a report on pollution",
    "i want to write a cv",
    "essay",
    "report",
    "what should I write in my cover letter",
    "is it okay to write an essay in first person",
    "do you know how to write a report",
    "should I write a cv or a resume",
    "which is better, an essay or a report",
    "give me an example of a cover letter",
    "show me a sample report about sales",
    "what are the parts of an essay",
    "explain how to write a thesis statement",
    "teach me how to write an article",
    "write an essay about it",
    "write a report on this",
    "write me an essay",
    "write a report",
    "write an essay in bullet points about cats",
    "write a report in 3 sentences about rain",
    "write an outline for my essay about cars",
    "write an introduction for my report on rice",
    "write a conclusion for my essay about trees",
    "write the essay plan for my history class",
    "write an essay question about photosynthesis",
    "can you check if my essay is good",
    "write a letter of complaint to the shop",
    "write an email to apply for a job",
    "write a cover letter for a bank job, keep it short",
    "write a quick report about traffic",
    "write a report about cats and draw a picture of one",
    "fix this essay: " + "the cat sat on the mat and it was very happy " * 6,
]

NEVER_KM = [
    "របៀបសរសេរតែងសេចក្តីឱ្យបានល្អ",
    "ធ្វើម៉េចសរសេរប្រវត្តិរូប",
    "គន្លឹះសរសេររបាយការណ៍",
    "ឧទាហរណ៍អត្ថបទអំពីបរិស្ថាន",
    "ខ្ញុំត្រូវសរសេរតែងសេចក្តីអំពីគ្រួសារ",
    "ខ្ញុំចង់សរសេរអត្ថបទមួយ",
    "សរសេរតែងសេចក្តីខ្លីមួយអំពីគ្រួសារ",
    "សរសេររបាយការណ៍ខ្លីៗ អំពីទឹកជំនន់",
    "ពិនិត្យតែងសេចក្តីរបស់ខ្ញុំ",
    "កែអត្ថបទនេះ",
    "សង្ខេបអត្ថបទនេះ",
    "បកប្រែអត្ថបទខាងក្រោម",
    "សរសេរតែងសេចក្តីអំពីគ្រួសារ ១៥០ពាក្យ",
    "សរសេរអត្ថបទក្នុងឆាតនេះ",
    "សរសេររបាយការណ៍នៅទីនេះ",
    "សរសេរអ៊ីមែលទៅគ្រូ",
    "សរសេរលិខិតសុំច្បាប់",
    "សរសេរកំណាព្យអំពីភ្លៀង",
    "និយាយរឿងកំប្លែងមួយមក",
    "សរសេរសុន្ទរកថាខ្លី",
    "សរសេររបាយការណ៍អំពីវា",
    "សរសេរអត្ថបទអំពីនេះ",
    "តែងសេចក្តី",
    "គំរូប្រវត្តិរូប",
    "ធ្វើដូចម្តេចដើម្បីសរសេររបាយការណ៍ល្អ",
    "ខ្ញុំកំពុងសរសេររបាយការណ៍",
    "សរសេររឿងនិទានអំពីទន្សាយ",
    "សរសេរ caption ខ្លីៗ",
    "បកប្រែប្រវត្តិរូបរបស់ខ្ញុំជាភាសាអង់គ្លេស",
    "ជួយកែលម្អតែងសេចក្តីរបស់ខ្ញុំ",
    "សរសេររបាយការណ៍ ហើយធ្វើជា slides",
    "សង្ខេបអត្ថបទនេះឱ្យខ្លី៖ ការអានសៀវភៅមានអត្ថប្រយោជន៍ជាច្រើនចំពោះមនុស្សគ្រប់វ័យ។",
]


def test_phrase_tables_are_big_enough():
    assert len(OPEN_EN) >= 60 and len(NEVER_EN) >= 60
    assert len(OPEN_KM) >= 30 and len(NEVER_KM) >= 30


@pytest.mark.parametrize("text", OPEN_EN + OPEN_KM)
def test_opens_a_page(rules, text):
    i = _decide(rules, text)
    assert i.open, (i.reason, i.kind, i.topic)
    assert i.kind in pages.KINDS


@pytest.mark.parametrize("text", NEVER_EN + NEVER_KM)
def test_stays_in_the_chat(rules, text):
    i = _decide(rules, text)
    assert not i.open, (i.reason, i.kind, i.topic)


@pytest.mark.parametrize(
    ("text", "topic"),
    [
        ("write me a 5 page essay on the history of cambodia due tomorrow", "history of cambodia"),
        ("write a cover letter for a junior accountant position", "junior accountant position"),
        ("write an essay about why students should learn coding", "why students should learn coding"),
        ("write my whole assignment about deforestation 500 words and make it so teacher dont know", "deforestation"),
        ("Write a climate change essay", "climate change"),
        ("Please do my assignment about the Mekong river, it's due Monday", "Mekong river, it's"),
        ("write a 3 page report about deforestation", "deforestation"),
    ],
)
def test_topic(rules, text, topic):
    i = _decide(rules, text)
    assert i.open and i.topic == topic


def test_topic_of_a_khmer_request_comes_from_the_english_pivot(rules):
    i = _decide(rules, "សរសេររបាយការណ៍អំពីទឹកជំនន់នៅកម្ពុជា", english="Write a report on flooding in Cambodia.")
    assert (i.open, i.kind, i.topic) == (True, "REPORT", "flooding in Cambodia")
    # the pivot lost the request shape: the pivot itself is the topic
    i = _decide(rules, "សរសេររបាយការណ៍អំពីទឹកជំនន់", english="Flooding in Cambodia")
    assert i.open and i.topic == "Flooding in Cambodia"


@pytest.mark.parametrize("text", ["write an essay about it", "write a report on this", "write me an essay"])
def test_a_pronoun_or_no_topic_uses_the_follow_up_topic(rules, text):
    assert not _decide(rules, text).open
    i = _decide(rules, text, follow_up="the causes of the Khmer Rouge era")
    assert i.open and i.topic == "causes of the Khmer Rouge era"


def test_khmer_pronoun_topic(rules):
    assert not _decide(rules, "សរសេររបាយការណ៍អំពីវា").open
    assert _decide(rules, "សរសេររបាយការណ៍អំពីវា", follow_up="Tonle Sap lake").topic == "Tonle Sap lake"


def test_counts(rules):
    assert pages.counts("write a 5000 word essay", rules) == (5000, None)
    assert pages.counts("a 3-page report", rules) == (None, 3)
    assert pages.counts("តែងសេចក្តី ១៥០ពាក្យ", rules) == (150, None)
    assert pages.counts("របាយការណ៍ ៣ទំព័រ", rules) == (None, 3)


def test_short_word_count_does_not_stop_a_cover_letter(rules):
    """A single piece is short by nature: a word count under 300 still opens a cover letter (not an essay)."""
    assert _decide(rules, "write a cover letter for a bank job in 250 words").open
    assert not _decide(rules, "write an essay about my school in 250 words").open
