-- Rules panel: the harness rule ids a person switched off (JSON array of strings). Empty = every rule on.
ALTER TABLE user_settings ADD COLUMN disabled_rules JSONB NOT NULL DEFAULT '[]';
