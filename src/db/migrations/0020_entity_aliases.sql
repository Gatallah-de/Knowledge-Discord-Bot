-- 0020: one graph node per entity (src/core/entityNames.ts).
-- Other names an entity goes by (AfD → Alternative for Germany, DW → Deutsche Welle), keyed by
-- entityKey (lowercase, spacing normalized). Seeded by the code on startup (source 'seed'), and
-- filled from the aliases Claude returns per entity (source 'claude').
CREATE TABLE entity_aliases (
  alias_key       TEXT PRIMARY KEY,
  canonical_key   TEXT NOT NULL,
  canonical_label TEXT NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('seed', 'claude')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_entity_aliases_canonical ON entity_aliases (canonical_key);

-- Which linking rule an item's item_entities rows follow (ENTITY_LINK_VERSION in
-- src/core/graph.ts). NULL or older: maintenance links the item again from its stored entities.
ALTER TABLE items ADD COLUMN entities_linked_with TEXT;
