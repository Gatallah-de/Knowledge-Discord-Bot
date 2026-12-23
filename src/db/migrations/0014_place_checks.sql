-- 0014: Claude's answers to "is this topic a geographic region?" and "is this place inside
-- it?", cached so each is asked once per prompt version (src/llm/places.ts).
CREATE TABLE region_topics (
  prompt_version TEXT NOT NULL,
  topic          TEXT NOT NULL,
  is_region      BOOLEAN NOT NULL,
  model          TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (prompt_version, topic)
);
CREATE TABLE place_checks (
  prompt_version TEXT NOT NULL,
  region         TEXT NOT NULL,
  place          TEXT NOT NULL,
  inside         BOOLEAN NOT NULL,
  model          TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (prompt_version, region, place)
);
