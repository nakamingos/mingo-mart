-- A null certificate is unknown, including on checkpoints written before this migration.
ALTER TABLE public.blocks
    ADD COLUMN "cleanBlockParentHash" text,
    ADD COLUMN "cleanBlockHash" text,
    ADD COLUMN "pendingCleanBlockHash" text,
    ADD COLUMN "manualReplayThrough" bigint,
    ADD COLUMN "replayRequiredBlock" bigint;

-- An older image or a manual SQL rewind must not carry a certificate forward.
CREATE FUNCTION public.clear_legacy_block_proofs() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb->>'x-indexer-block-proof' IS DISTINCT FROM '1' THEN
        NEW."cleanBlockHash" := NULL;
        NEW."cleanBlockParentHash" := NULL;
        NEW."pendingCleanBlockHash" := NULL;
        NEW."replayRequiredBlock" := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER clear_legacy_block_proofs BEFORE INSERT OR UPDATE ON public.blocks
FOR EACH ROW EXECUTE FUNCTION public.clear_legacy_block_proofs();
