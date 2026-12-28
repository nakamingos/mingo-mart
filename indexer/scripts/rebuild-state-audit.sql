-- Run with psql -XqAt -v ON_ERROR_STOP=1. Compare two stopped databases at the same block.
-- Emit one deterministic record per row so a diff identifies missing or changed data.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL row_security = off;

SELECT format('SELECT %L || chr(9) || to_jsonb(t)::text FROM public.%I t ORDER BY to_jsonb(t)::text COLLATE "C"',
              name, name)
FROM unnest(ARRAY['events', 'early_items', 'ethscriptions', 'wrapped_ethscriptions',
                  'nfts', 'listings', 'bids', 'auctions', 'auctionBids']) WITH ORDINALITY AS tables(name, pos)
ORDER BY pos
\gexec

-- Compare even empty tables' foreign keys and whether PostgreSQL has validated them.
SELECT 'foreign_key' || chr(9) || jsonb_build_array(rel.relname, con.conname,
       pg_get_constraintdef(con.oid), con.convalidated)::text
FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
WHERE con.contype = 'f' AND rel.relnamespace = 'public'::regnamespace
ORDER BY rel.relname COLLATE "C", con.conname COLLATE "C";
COMMIT;
