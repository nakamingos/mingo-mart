-- psql, on the isolated candidate after chain replay. A conflict aborts the entire import.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TIME ZONE 'UTC';
CREATE TEMP TABLE saved_events (payload jsonb NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE saved_numbers ("hashId" text PRIMARY KEY, block bigint NOT NULL,
    tx_index bigint NOT NULL, number integer NOT NULL) ON COMMIT DROP;
\copy saved_events FROM 'unreplayable-events.csv' WITH (FORMAT csv)
\copy saved_numbers FROM 'early-numbers.csv' WITH (FORMAT csv)

INSERT INTO public.events
SELECT (jsonb_populate_record(NULL::public.events, s.payload)).* FROM saved_events s
ON CONFLICT ("txId") DO NOTHING;

UPDATE public.early_items e SET number = s.number FROM saved_numbers s
WHERE (e."hashId", e.block, e.tx_index) = (s."hashId", s.block, s.tx_index)
  AND e.number IS NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM saved_events s LEFT JOIN public.events e ON e."txId" = s.payload->>'txId'
               WHERE to_jsonb(e) IS DISTINCT FROM s.payload) THEN
        RAISE EXCEPTION 'An unreplayable event differs from its archived row';
    END IF;
    IF EXISTS (SELECT 1 FROM saved_numbers s LEFT JOIN public.early_items e
               ON (e."hashId", e.block, e.tx_index) = (s."hashId", s.block, s.tx_index)
               WHERE e.number IS DISTINCT FROM s.number) THEN
        RAISE EXCEPTION 'An archived early item is missing, moved, or numbered differently';
    END IF;
END;
$$;
COMMIT;
