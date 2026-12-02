-- Model metrics (feature 14): GET /api/metrics/summary reads one user's turns in a date range.
CREATE INDEX idx_turn_metrics_user_created ON turn_metrics(user_id, created_at);

-- Custom instructions: two texts per account, sent to prepare as untrusted user text. NULL = not set.
ALTER TABLE user_settings ADD COLUMN about_me TEXT NULL CHECK (char_length(about_me) <= 1500);
ALTER TABLE user_settings ADD COLUMN how_to_answer TEXT NULL CHECK (char_length(how_to_answer) <= 1500);

-- Pages → Documents: the Document a page was last copied into (a copy, not a live link) and the page revision copied.
ALTER TABLE pages ADD COLUMN source_copy_document_id UUID NULL REFERENCES documents(id) ON DELETE SET NULL;
ALTER TABLE pages ADD COLUMN source_copy_revision BIGINT NULL;
CREATE INDEX idx_pages_source_copy_document ON pages(source_copy_document_id);
