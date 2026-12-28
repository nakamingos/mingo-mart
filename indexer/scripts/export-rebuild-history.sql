-- psql, from a private backup directory on the frozen reference. Both files share a snapshot.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL row_security = off;
\copy (SELECT to_jsonb(e) FROM public.events e WHERE e."blockNumber" IS NULL OR e."txIndex" IS NULL OR nullif(e."txHash", '') IS NULL ORDER BY e."txId") TO 'unreplayable-events.csv' WITH (FORMAT csv)
\copy (SELECT "hashId", block, tx_index, number FROM public.early_items WHERE number IS NOT NULL ORDER BY "hashId") TO 'early-numbers.csv' WITH (FORMAT csv)
COMMIT;
