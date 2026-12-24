-- 0022: Claude's summary of what a topic's stories say about one entity (/entity), one per
-- entity, topic and window. stories_key names the stories it was written from: when new
-- stories arrive the key changes and the summary is written again, otherwise it is reused.
CREATE TABLE entity_summaries (
  entity_id      TEXT        NOT NULL,
  topic          TEXT        NOT NULL,
  time_window    TEXT        NOT NULL,
  stories_key    TEXT        NOT NULL,
  prompt_version TEXT        NOT NULL,
  model          TEXT        NOT NULL,
  summary        TEXT        NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, topic, time_window)
);
