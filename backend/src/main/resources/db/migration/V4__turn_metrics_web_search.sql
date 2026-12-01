-- What happened to the web search of a turn that asked for it (prepare_context.webOutcome):
-- SEARCHED, SKIPPED, NO_RESULTS or UNAVAILABLE; null when the turn did not ask for web search.
ALTER TABLE turn_metrics ADD COLUMN web_search VARCHAR(12);
