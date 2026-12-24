-- 0021: the spelling Claude used for each alias ("NRW", "memo"), so the alias rule in
-- src/core/entityNames.ts (aliasAllowed: short aliases must be written in capitals) can be
-- applied to aliases stored before it. Backfilled from the stored analyses' entities.
ALTER TABLE entity_aliases ADD COLUMN alias_text TEXT;

UPDATE entity_aliases a SET alias_text = w.al
FROM (
  SELECT DISTINCT ON (lower(btrim(al))) lower(btrim(al)) AS k, btrim(al) AS al
  FROM items i, jsonb_array_elements(CASE WHEN jsonb_typeof(i.entities) = 'array' THEN i.entities ELSE '[]' END) e,
       jsonb_array_elements_text(CASE WHEN jsonb_typeof(e->'aliases') = 'array' THEN e->'aliases' ELSE '[]' END) al
  ORDER BY lower(btrim(al)), btrim(al)
) w
WHERE a.source = 'claude' AND a.alias_key = w.k;
