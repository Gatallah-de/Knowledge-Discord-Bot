-- 0006: ledger of every Claude API call, for the monthly cost cap and cost reporting.
CREATE TABLE llm_calls (
  id                  BIGSERIAL PRIMARY KEY,
  purpose             TEXT        NOT NULL,          -- analyze | story_summary | ask | ...
  model               TEXT        NOT NULL,
  input_tokens        INTEGER     NOT NULL DEFAULT 0,
  output_tokens       INTEGER     NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER     NOT NULL DEFAULT 0,
  cache_read_tokens   INTEGER     NOT NULL DEFAULT 0,
  cost_usd            NUMERIC(12, 6) NOT NULL,
  ok                  BOOLEAN     NOT NULL DEFAULT true,
  error               TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_llm_calls_created ON llm_calls (created_at);
