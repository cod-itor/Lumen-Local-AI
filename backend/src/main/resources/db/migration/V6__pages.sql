-- Pages: documents the person and the AI write together. Content is Markdown. Only the person's save changes title, content or revision.
CREATE TABLE pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  title_source VARCHAR(8) NOT NULL DEFAULT 'DEFAULT' CHECK (title_source IN ('DEFAULT','AI','USER')),
  content TEXT NOT NULL DEFAULT '',
  content_bytes INTEGER NOT NULL DEFAULT 0,
  word_count INTEGER NOT NULL DEFAULT 0,
  revision BIGINT NOT NULL DEFAULT 0,
  origin VARCHAR(12) NOT NULL CHECK (origin IN ('BLANK','CHAT','IMPORT','MESSAGE','COPY','TRANSLATION')),
  chat_id UUID NULL REFERENCES chats(id) ON DELETE SET NULL,
  source_document_id UUID NULL REFERENCES documents(id) ON DELETE SET NULL,
  source_message_id UUID NULL REFERENCES messages(id) ON DELETE SET NULL,
  source_filename VARCHAR(255) NULL,
  sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  writing JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_pages_user ON pages(user_id, updated_at DESC);
CREATE INDEX idx_pages_chat ON pages(chat_id);
CREATE INDEX idx_pages_source_document ON pages(source_document_id);
CREATE INDEX idx_pages_source_message ON pages(source_message_id);

-- Earlier states of a page, kept so nothing the person wrote is lost.
CREATE TABLE page_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id UUID NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  content_bytes INTEGER NOT NULL,
  reason VARCHAR(16) NOT NULL CHECK (reason IN ('AUTO','MANUAL','BEFORE_AI','AI_WRITE','BEFORE_RESTORE','IMPORT','CONFLICT')),
  label VARCHAR(80) NULL,
  group_id UUID NULL,   -- BEFORE_AI only: the proposal group it was saved for; one BEFORE_AI version per (page_id, group_id)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_page_versions_page ON page_versions(page_id, created_at DESC);
CREATE INDEX idx_page_versions_user ON page_versions(user_id);

-- An AI result waiting for the person's yes or no. The browser applies it; the server never writes it into a page.
CREATE TABLE page_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id UUID NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  turn_id UUID NULL REFERENCES harness_turns(id) ON DELETE SET NULL,
  group_id UUID NOT NULL,
  message_id UUID NULL REFERENCES messages(id) ON DELETE SET NULL,
  kind VARCHAR(12) NOT NULL CHECK (kind IN ('SECTION','EDIT','CONTINUE','TRANSLATE')),
  op VARCHAR(12) NULL,
  tone VARCHAR(12) NULL,
  instruction VARCHAR(500) NULL,
  anchor JSONB NOT NULL,
  part_index SMALLINT NULL,
  part_total SMALLINT NULL,
  section_id VARCHAR(8) NULL,
  text TEXT NOT NULL,
  title VARCHAR(200) NULL,
  join_mode VARCHAR(6) NOT NULL DEFAULT 'BLOCK' CHECK (join_mode IN ('BLOCK','INLINE')),
  auto_accept BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(8) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','REJECTED','STALE')),
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  model VARCHAR(100) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ NULL
);
CREATE INDEX idx_page_proposals_page ON page_proposals(page_id, status);
CREATE INDEX idx_page_proposals_user ON page_proposals(user_id);
CREATE INDEX idx_page_proposals_turn ON page_proposals(turn_id);
CREATE INDEX idx_page_proposals_message ON page_proposals(message_id);
