-- 0010: channels following a topic get its digest posted daily (/follow).
CREATE TABLE subscriptions (
  id             BIGSERIAL   PRIMARY KEY,
  guild_id       TEXT        NOT NULL,
  channel_id     TEXT        NOT NULL,
  topic          TEXT        NOT NULL,                 -- normalized
  hour_utc       SMALLINT    NOT NULL CHECK (hour_utc BETWEEN 0 AND 23),
  created_by     TEXT        NOT NULL,                 -- Discord user ID
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_posted_at TIMESTAMPTZ,
  UNIQUE (channel_id, topic)
);
CREATE INDEX idx_subscriptions_guild ON subscriptions (guild_id);
