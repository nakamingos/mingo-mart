-- Mainnet wrapper metadata backfill. Existing membership rows must be checked once on their next movement.
CREATE TABLE public.emblem_vault_resolved (
    token_id text PRIMARY KEY
);

CREATE TABLE public.emblem_vault_pending (
    token_id text NOT NULL,
    tx_hash text NOT NULL,
    movement jsonb NOT NULL,
    attempts integer NOT NULL DEFAULT 1,
    retry_at timestamptz NOT NULL,
    PRIMARY KEY (token_id, tx_hash)
);
CREATE INDEX emblem_vault_pending_retry_idx ON public.emblem_vault_pending (retry_at);
ALTER TABLE public.emblem_vault_resolved ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emblem_vault_pending ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.emblem_vault_resolved, public.emblem_vault_pending FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.emblem_vault_resolved, public.emblem_vault_pending TO service_role;

CREATE FUNCTION public.apply_emblem_vault_movement(
    p_token_id text, p_wrappers jsonb, p_events jsonb, p_tx_hash text, p_block bigint, p_tx_index bigint, p_log_index bigint
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
    wrapper public.wrapped_ethscriptions;
    newer boolean;
    in_custody boolean;
    recorded_at timestamptz := clock_timestamp();
    member_number integer := 0;
BEGIN
    -- Serialize state changes for the same item, including two different tokens that held it.
    PERFORM 1 FROM public.ethscriptions e
    WHERE e."hashId" IN (SELECT x->>'hashId' FROM jsonb_array_elements(p_wrappers) x)
    ORDER BY e."hashId" FOR UPDATE;

    FOR wrapper IN SELECT * FROM jsonb_populate_recordset(NULL::public.wrapped_ethscriptions, p_wrappers) LOOP
        IF wrapper."wrapperTokenId" IS DISTINCT FROM p_token_id OR wrapper."wrapperVenue" IS DISTINCT FROM 'emblem-vault' THEN
            RAISE EXCEPTION 'Mismatched Emblem Vault member';
        END IF;
        SELECT EXISTS (
            SELECT FROM public.events e
            WHERE e."hashId" = wrapper."hashId" AND e.venue = 'emblem-vault' AND (
                (e."blockNumber", e."txIndex") > (p_block, p_tx_index)
                OR ((e."blockNumber", e."txIndex") = (p_block, p_tx_index)
                    AND coalesce(substring(e."txId" FROM '-log-([0-9]+)-')::bigint, -1) > p_log_index)
            )
        ) OR EXISTS (
            SELECT FROM public.wrapped_ethscriptions w
            WHERE w."hashId" = wrapper."hashId" AND w."wrapperVenue" = 'emblem-vault'
              AND greatest(w."wrappedAtBlock", w."unwrappedAtBlock") > p_block
        ) INTO newer;

        SELECT EXISTS (
            SELECT FROM public.ethscriptions e WHERE e."hashId" = wrapper."hashId"
              AND e.owner = wrapper."vaultAddress"
        ) INTO in_custody;

        -- A replay can add history and membership without claiming current custody.
        IF p_block IS NULL AND EXISTS (
            SELECT FROM public.wrapped_ethscriptions w
            WHERE w."hashId" = wrapper."hashId" AND w."wrapperVenue" = wrapper."wrapperVenue" AND w.active
              AND (w."wrapperContract", w."wrapperTokenId") <> (wrapper."wrapperContract", p_token_id)
        ) THEN newer := true; END IF;

        IF p_block IS NOT NULL AND wrapper.active AND in_custody AND NOT newer THEN
            UPDATE public.wrapped_ethscriptions w SET active = false, "updatedAt" = now()
            WHERE w."hashId" = wrapper."hashId" AND w."wrapperVenue" = wrapper."wrapperVenue" AND w.active
              AND (w."wrapperContract", w."wrapperTokenId") <> (wrapper."wrapperContract", p_token_id);
        END IF;

        wrapper.active := wrapper.active AND in_custody AND NOT newer;
        IF NOT wrapper.active THEN wrapper."wrappedOwner" := NULL; END IF;
        member_number := member_number + 1;

        INSERT INTO public.wrapped_ethscriptions AS w ("hashId", "wrapperVenue", "wrapperContract", "wrapperTokenId",
            "vaultAddress", "wrappedOwner", active, status, "metadataUrl", metadata, "wrappedAtBlock",
            "unwrappedAtBlock", "wrappedTxHash", "unwrappedTxHash", "lastMetadataSyncAt", "createdAt", "updatedAt")
        VALUES (wrapper."hashId", wrapper."wrapperVenue", wrapper."wrapperContract", p_token_id,
            wrapper."vaultAddress", wrapper."wrappedOwner", wrapper.active, wrapper.status, wrapper."metadataUrl",
            wrapper.metadata, wrapper."wrappedAtBlock", wrapper."unwrappedAtBlock", wrapper."wrappedTxHash",
            wrapper."unwrappedTxHash", wrapper."lastMetadataSyncAt", recorded_at + member_number * interval '1 microsecond', now())
        ON CONFLICT ("wrapperVenue", "wrapperContract", "wrapperTokenId", "hashId") DO UPDATE
        SET "vaultAddress" = excluded."vaultAddress", "wrappedOwner" = excluded."wrappedOwner",
            active = excluded.active, status = excluded.status, "metadataUrl" = excluded."metadataUrl",
            "wrappedAtBlock" = coalesce(w."wrappedAtBlock", excluded."wrappedAtBlock"),
            "wrappedTxHash" = coalesce(w."wrappedTxHash", excluded."wrappedTxHash"),
            "unwrappedAtBlock" = excluded."unwrappedAtBlock", "unwrappedTxHash" = excluded."unwrappedTxHash",
            "lastMetadataSyncAt" = excluded."lastMetadataSyncAt", "updatedAt" = now()
        WHERE NOT newer AND p_block IS NOT NULL;
    END LOOP;

    INSERT INTO public.events ("txId","txHash","hashId","blockNumber","txIndex","blockHash","blockTimestamp",type,venue,"from","to",value)
    SELECT e."txId",e."txHash",e."hashId",e."blockNumber",e."txIndex",e."blockHash",e."blockTimestamp",e.type,e.venue,e."from",e."to",e.value
    FROM jsonb_populate_recordset(NULL::public.events, p_events) e
    -- Earlier replays or repairs can have recorded the same sale under another member of this vault.
    WHERE e.type <> 'HashBought' OR NOT EXISTS (
        SELECT FROM public.events prior
        WHERE prior."txHash" = e."txHash" AND prior.venue = e.venue AND prior.type = e.type
          AND prior."hashId" IN (SELECT x->>'hashId' FROM jsonb_array_elements(p_wrappers) x)
          AND (
              left(prior."txId", -length(prior."hashId")) = left(e."txId", -length(e."hashId"))
              OR (prior."txId" ~* '^0x[0-9a-f]{64}-[0-9]+-[0-9]+$'
                  AND prior."from" = e."from" AND prior."to" = e."to" AND prior.value = e.value)
          )
    )
    ON CONFLICT ("txId") DO NOTHING;

    IF member_number > 0 THEN
        INSERT INTO public.emblem_vault_resolved (token_id) VALUES (p_token_id) ON CONFLICT DO NOTHING;
    END IF;
    DELETE FROM public.emblem_vault_pending WHERE token_id = p_token_id AND tx_hash = p_tx_hash;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_emblem_vault_movement(text,jsonb,jsonb,text,bigint,bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_emblem_vault_movement(text,jsonb,jsonb,text,bigint,bigint,bigint) TO service_role;

-- Emblem metadata can omit deposits. Find tracked items at the vault at the transfer's chain position.
CREATE FUNCTION public.emblem_vault_items_at(p_address text, p_block bigint, p_tx_index bigint, p_include_tx boolean)
RETURNS TABLE ("hashId" text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
    WITH candidates AS (
        SELECT DISTINCT e."hashId"
        FROM public.events e
        WHERE e."to" = p_address AND e.venue = 'native-ethscriptions' AND e.type IN ('created','transfer')
          AND ((e."blockNumber", e."txIndex") < (p_block, p_tx_index)
               OR (p_include_tx AND (e."blockNumber", e."txIndex") = (p_block, p_tx_index)))
    )
    SELECT c."hashId" FROM candidates c
    JOIN LATERAL (
        SELECT e."to"
        FROM public.events e
        WHERE e."hashId" = c."hashId" AND e.venue = 'native-ethscriptions' AND e.type IN ('created','transfer')
          AND ((e."blockNumber", e."txIndex") < (p_block, p_tx_index)
               OR (p_include_tx AND (e."blockNumber", e."txIndex") = (p_block, p_tx_index)))
        ORDER BY e."blockNumber" DESC, e."txIndex" DESC,
                 coalesce(substring(e."txId" FROM '-log-([0-9]+)-')::bigint, -1) DESC, e."txId" DESC
        LIMIT 1
    ) latest ON latest."to" = p_address
    ORDER BY c."hashId";
$$;
REVOKE ALL ON FUNCTION public.emblem_vault_items_at(text,bigint,bigint,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.emblem_vault_items_at(text,bigint,bigint,boolean) TO service_role;
