-- 0003: make cross-source duplicate detection possible.
--
-- ux_items_canonical_hash was unique over all rows, so an item could never store the same
-- canonical hash as the primary it duplicates: the enrich update failed, and the item was
-- never marked as a duplicate. Uniqueness now applies to primaries only.

DROP INDEX IF EXISTS ux_items_canonical_hash;
DROP INDEX IF EXISTS uq_items_primary_canonical; -- lower(canonical_url) also folded case-sensitive paths together
DROP INDEX IF EXISTS idx_items_canonical_ci;

CREATE UNIQUE INDEX ux_items_primary_canonical_hash
  ON items (canonical_hash)
  WHERE canonical_hash IS NOT NULL AND duplicate_of IS NULL;
CREATE INDEX idx_items_canonical_hash ON items (canonical_hash);

-- Deleting a primary deletes its duplicates. ON DELETE SET NULL would turn them all into
-- primaries with the same hash at once, which the index above rejects.
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'items'::regclass AND con.contype = 'f' AND att.attname = 'duplicate_of'
  LOOP
    EXECUTE format('ALTER TABLE items DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

ALTER TABLE items
  ADD CONSTRAINT items_duplicate_of_fkey FOREIGN KEY (duplicate_of) REFERENCES items(id) ON DELETE CASCADE;
