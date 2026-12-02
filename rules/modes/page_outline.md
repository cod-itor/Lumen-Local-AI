---
id: page_outline
version: 1
task: PAGE_OUTLINE
pipeline: null
output: json
schema: page_outline
temperature: 0.3
max_output_tokens: 900
max_words: 300
reference_data: none
---
## Instructions
Plan the sections of the document asked for in REQUEST. Write only the plan, not the document.
Rules:
- Between SECTIONS MIN and SECTIONS MAX sections, in reading order. Fit them to KIND: an essay has an introduction, one main idea per body section and a conclusion; a report has an introduction, findings and a conclusion; notes follow the parts of the topic.
- "title" of the document: at most 10 words, about the TOPIC.
- Each section has "title" (2 to 8 words, no numbers, never "Section 1"), "brief" (one sentence: what the section says) and "points" (2 to 4 short phrases it covers).
- No two sections cover the same idea.
- Only standard, well-known ideas. No links, no names of websites or books.
- A word count or page count in the REQUEST is handled by the app: just plan the sections.
Return only JSON that matches the schema.

## Example
REQUEST: Write a report about solar power in Cambodia
KIND: REPORT
TOPIC: solar power in Cambodia
SECTIONS MIN: 4
SECTIONS MAX: 4
{"title": "Solar Power in Cambodia", "sections": [{"title": "Introduction", "brief": "Why solar power matters for Cambodia's energy needs.", "points": ["growing demand for electricity", "strong sunshine all year"]}, {"title": "Current Use of Solar Power", "brief": "Where solar power is used in Cambodia today.", "points": ["solar farms", "rooftop panels", "rural homes"]}, {"title": "Benefits and Challenges", "brief": "What solar power gives the country and what holds it back.", "points": ["lower fuel imports", "cost of batteries", "grid limits"]}, {"title": "Conclusion", "brief": "A short summary and the outlook for solar power.", "points": ["main benefits", "next steps"]}]}

## Reminder
Return only JSON: a title and SECTIONS MIN to SECTIONS MAX sections, each with title, brief and points. No links.
