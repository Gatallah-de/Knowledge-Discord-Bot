-- Words that mark a feed entry as possibly about a place topic: its adjective and demonym forms,
-- main regions and largest cities, in English, German and Arabic ("german", "deutschen", "bavaria",
-- "hamburg" for germany). Feeds only pre-filter with them; Claude's relevance check still
-- decides. NULL: not asked yet (topics classified before this), filled once on next use.
ALTER TABLE topic_types ADD COLUMN match_terms TEXT[];
