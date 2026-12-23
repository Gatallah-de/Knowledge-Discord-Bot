-- 0011: apply the tag-feed rule (src/embed/relevance.ts) to items judged before it existed:
-- an item from a tag feed (DEV, Lobsters) for which Claude listed no technologies keeps the tag.
UPDATE item_topics t
SET relevant = true
FROM items i
WHERE i.id = t.item_id
  AND i.source IN ('devto', 'lobsters')
  AND i.technologies = '{}'
  AND t.relevant = false;
