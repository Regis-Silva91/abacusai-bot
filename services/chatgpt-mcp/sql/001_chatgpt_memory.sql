-- Dedicated memory schema for the ChatGPT ↔ AbacusAI integration.
-- Run only in the separate Abacus-ChatGPT database, never in Maná Diário or VivaFit.
CREATE SCHEMA IF NOT EXISTS chatgpt_private;
REVOKE ALL ON SCHEMA chatgpt_private FROM PUBLIC;

CREATE TABLE IF NOT EXISTS chatgpt_private.chatgpt_memory (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE chatgpt_private.chatgpt_memory ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS chatgpt_memory_user_created_idx
  ON chatgpt_private.chatgpt_memory (user_id, created_at DESC);
