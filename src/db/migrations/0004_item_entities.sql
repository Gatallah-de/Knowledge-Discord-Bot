-- 0004: derive the graph from per-item entity links instead of accumulating it.
--
-- Graph builds added every recent item's counts to the edge weights again on each run,
-- so weights grew with the number of rebuilds and items never dropped out. Enrichment now
-- records which entities an item mentions (item_entities), and a graph build recomputes
-- the topic's edges from it, replacing the weights.

CREATE TABLE item_entities (
  item_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, entity_id)
);
CREATE INDEX idx_item_entities_entity ON item_entities (entity_id, item_id);

-- Backfill from items.entities ([{text, type}]). Node ids match hashId(["entity", type, label])
-- in src/util/hashing.ts: sha256 hex of the parts joined with "|", type and label lowercased.
CREATE TEMP TABLE backfill ON COMMIT DROP AS
SELECT DISTINCT
  i.id AS item_id,
  btrim(x->>'text') AS label,
  upper(COALESCE(NULLIF(btrim(x->>'type'), ''), 'TERM')) AS type
FROM items i
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(i.entities) = 'array' THEN i.entities ELSE '[]'::jsonb END
) AS x
WHERE jsonb_typeof(x) = 'object' AND btrim(COALESCE(x->>'text', '')) <> '';

ALTER TABLE backfill ADD COLUMN entity_id TEXT;
UPDATE backfill
SET entity_id = encode(sha256(convert_to('entity|' || lower(type) || '|' || lower(label), 'UTF8')), 'hex');

INSERT INTO nodes (id, label, type)
SELECT DISTINCT ON (entity_id) entity_id, label, type FROM backfill ORDER BY entity_id, label
ON CONFLICT (id) DO NOTHING;

INSERT INTO item_entities (item_id, entity_id)
SELECT DISTINCT item_id, entity_id FROM backfill
ON CONFLICT DO NOTHING;

-- Existing weights are inflated by repeated builds; graphs are rebuilt from item_entities.
DELETE FROM edges;
