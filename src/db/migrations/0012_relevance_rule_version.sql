-- 0012: which relevance rule judged each (item, topic) pair. NULL = a rule older than
-- relevance-v2; maintenance re-judges pairs whose rule is older than the current one.
ALTER TABLE item_topics ADD COLUMN judged_with TEXT;
CREATE INDEX idx_item_topics_judged_with ON item_topics (judged_with);
