-- Indexes found missing in review (2026-11-18). No data or column changes.

-- Storage quota: SUM(size_bytes) per user ran as a sequential scan on every upload and image job.
CREATE INDEX IF NOT EXISTS idx_images_user ON images (user_id);

-- Foreign keys without an index: every delete of the parent row scanned the whole child table
-- (deleting a chat with N messages scanned harness_turns about 3N times).
CREATE INDEX IF NOT EXISTS idx_turns_chat ON harness_turns (chat_id) WHERE chat_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_turns_user_message ON harness_turns (user_message_id) WHERE user_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_turns_result_message ON harness_turns (result_message_id) WHERE result_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_chats_active_leaf ON chats (active_leaf_id) WHERE active_leaf_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz ON quiz_attempts (quiz_id);
CREATE INDEX IF NOT EXISTS idx_chat_documents_document ON chat_documents (document_id);
CREATE INDEX IF NOT EXISTS idx_images_parent ON images (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_image_sessions_cover ON image_sessions (cover_image_id) WHERE cover_image_id IS NOT NULL;
