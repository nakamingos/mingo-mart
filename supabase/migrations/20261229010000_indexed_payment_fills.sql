-- One payment per settlement log or paid calldata batch. Item transfers retain their own identities.
CREATE TABLE public.indexed_payment_fills (
    sepolia boolean NOT NULL,
    venue text NOT NULL,
    tx_hash text NOT NULL,
    log_index bigint NOT NULL,
    PRIMARY KEY (sepolia, venue, tx_hash, log_index)
);
ALTER TABLE public.indexed_payment_fills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.indexed_payment_fills FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.indexed_payment_fills TO service_role;

CREATE OR REPLACE FUNCTION public.apply_emblem_vault_movement(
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
    fill public.events;
    fill_log bigint;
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
    WHERE e.type <> 'HashBought'
    ON CONFLICT ("txId") DO NOTHING;

    FOR fill IN SELECT * FROM jsonb_populate_recordset(NULL::public.events, p_events) WHERE type='HashBought' LOOP
        fill_log := substring(fill."txId" FROM '-log-([0-9]+)-')::bigint;
        IF fill_log IS NULL OR fill.venue NOT IN ('opensea', 'blur') THEN
            RAISE EXCEPTION 'Invalid wrapper sale fill';
        END IF;
        INSERT INTO public.indexed_payment_fills (sepolia, venue, tx_hash, log_index)
        VALUES (false, fill.venue, fill."txHash", fill_log) ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN CONTINUE; END IF;

        -- Keep a sale already recorded for this fill, including historical repairs.
        IF EXISTS (
            SELECT FROM public.events e WHERE e."txHash"=fill."txHash" AND e.venue=fill.venue AND e.type='HashBought'
            AND (substring(e."txId" FROM '-log-([0-9]+)-')::bigint=fill_log
              OR (e."txId" ~* '^0x[0-9a-f]{64}-[0-9]+-[0-9]+$'
                AND e."hashId" IN (SELECT x->>'hashId' FROM jsonb_array_elements(p_wrappers) x)
                AND e."from"=fill."from" AND e."to"=fill."to" AND e.value=fill.value))
        ) THEN CONTINUE; END IF;
        INSERT INTO public.events ("txId","txHash","hashId","blockNumber","txIndex","blockHash","blockTimestamp",type,venue,"from","to",value)
        VALUES (fill."txId",fill."txHash",fill."hashId",fill."blockNumber",fill."txIndex",fill."blockHash",
                fill."blockTimestamp",fill.type,fill.venue,fill."from",fill."to",fill.value)
        ON CONFLICT ("txId") DO NOTHING;
    END LOOP;

    IF member_number > 0 THEN
        INSERT INTO public.emblem_vault_resolved (token_id) VALUES (p_token_id) ON CONFLICT DO NOTHING;
    END IF;
    DELETE FROM public.emblem_vault_pending WHERE token_id = p_token_id AND tx_hash = p_tx_hash;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_emblem_vault_movement(text,jsonb,jsonb,text,bigint,bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_emblem_vault_movement(text,jsonb,jsonb,text,bigint,bigint,bigint) TO service_role;

-- Native transfers still use the existing activity type. One accepted member of a paid batch
-- carries the unsplit payment, and each other member carries zero.
CREATE FUNCTION public.save_paid_native_batch_transfer(p_event jsonb, p_sepolia boolean)
RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
    ev public.events := jsonb_populate_record(NULL::public.events, p_event);
    events_table regclass := CASE WHEN p_sepolia THEN 'public.events_sepolia'::regclass ELSE 'public.events'::regclass END;
    existing_value text;
    older_payment boolean;
    claimed integer;
BEGIN
    IF ev.venue IS DISTINCT FROM 'native-ethscriptions' OR ev.type IS DISTINCT FROM 'transfer' THEN
        RAISE EXCEPTION 'Expected a native batch transfer';
    END IF;

    INSERT INTO public.indexed_payment_fills (sepolia, venue, tx_hash, log_index)
    VALUES (p_sepolia, ev.venue, ev."txHash", -1) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS claimed = ROW_COUNT;

    EXECUTE format('SELECT value FROM %s WHERE "txId"=$1 OR ("txHash"=$2 AND "hashId"=$3
        AND "from"=$4 AND "to"=$5 AND type=''transfer'' AND (venue IS NULL OR venue=''native-ethscriptions'')
        AND "txId" ~* ''^0x[0-9a-f]{64}-[0-9]+-[0-9]+$'') LIMIT 1', events_table)
        INTO existing_value USING ev."txId", ev."txHash", ev."hashId", ev."from", ev."to";
    IF existing_value IS NOT NULL THEN RETURN existing_value; END IF;

    EXECUTE format('SELECT EXISTS (SELECT FROM %s WHERE "txHash"=$1 AND type=''transfer''
        AND (venue IS NULL OR venue=''native-ethscriptions'') AND value::numeric > 0
        AND ("txId" LIKE ''%%-input-%%'' OR "txId" ~* ''^0x[0-9a-f]{64}-[0-9]+-[0-9]+$''))', events_table)
        INTO older_payment USING ev."txHash";
    IF claimed=0 OR older_payment THEN ev.value := '0'; END IF;

    EXECUTE format('INSERT INTO %s ("txId","txHash","hashId","blockNumber","txIndex","blockHash","blockTimestamp",type,venue,"from","to",value)
        VALUES (($1)."txId",($1)."txHash",($1)."hashId",($1)."blockNumber",($1)."txIndex",($1)."blockHash",($1)."blockTimestamp",
                ($1).type,($1).venue,($1)."from",($1)."to",($1).value)
        ON CONFLICT ("txId") DO NOTHING', events_table) USING ev;
    RETURN ev.value;
END;
$$;
REVOKE ALL ON FUNCTION public.save_paid_native_batch_transfer(jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_paid_native_batch_transfer(jsonb,boolean) TO service_role;
