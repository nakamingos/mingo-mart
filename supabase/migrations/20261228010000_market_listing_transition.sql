-- PostgREST executes this call in one transaction, including the seller check on removal.
CREATE FUNCTION public.apply_market_listing_event(p_event jsonb, p_sepolia boolean, p_legacy_delist boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
    ev public.events := jsonb_populate_record(NULL::public.events, p_event);
    listings_table regclass := CASE WHEN p_sepolia THEN 'public.listings_sepolia'::regclass ELSE 'public.listings'::regclass END;
    events_table regclass := CASE WHEN p_sepolia THEN 'public.events_sepolia'::regclass ELSE 'public.events'::regclass END;
    affected bigint;
BEGIN
    IF ev.venue NOT IN ('mingomart-market', 'floored-market','etherphunks-market','memescribe-market') OR ev.venue IS NULL THEN
        RAISE EXCEPTION 'Unsupported market venue';
    END IF;
    IF ev.type = 'HashOffered' THEN
        EXECUTE format('INSERT INTO %s ("hashId",venue,"createdAt","txHash",listed,"minValue","listedBy","toAddress",l2)
            VALUES ($1,$2,$3,$4,true,$5,$6,$7,false)
            ON CONFLICT ("hashId",venue) DO UPDATE SET
            "createdAt"=excluded."createdAt","txHash"=excluded."txHash",listed=true,
            "minValue"=excluded."minValue","listedBy"=excluded."listedBy","toAddress"=excluded."toAddress",l2=false', listings_table)
            USING ev."hashId",ev.venue,ev."blockTimestamp",ev."txHash",ev.value,ev."from",ev."to";
    ELSIF ev.type IN ('HashBought','HashNoLongerForSale') THEN
        -- MemeScribe validates historical custody and the buyer's native transfer in the handler.
        -- Early EtherPhunks delistings clear the item's single slot regardless of the listed seller.
        IF ev.venue = 'memescribe-market' OR
           (ev.venue = 'etherphunks-market' AND ev.type = 'HashNoLongerForSale' AND p_legacy_delist) THEN
            EXECUTE format('DELETE FROM %s WHERE "hashId"=$1 AND venue=$2', listings_table)
                USING ev."hashId",ev.venue;
        ELSE
            EXECUTE format('DELETE FROM %s WHERE "hashId"=$1 AND venue=$2 AND lower("listedBy")=$3', listings_table)
                USING ev."hashId",ev.venue,ev."from";
        END IF;
        GET DIAGNOSTICS affected = ROW_COUNT;
        IF affected = 0 AND ev.venue <> 'memescribe-market' THEN RETURN false; END IF;
    ELSE
        RAISE EXCEPTION 'Unsupported market event';
    END IF;

    -- Preserve matching ordinal-ID history from older indexers, as StorageService.addEvents does.
    EXECUTE format('INSERT INTO %1$s ("txId","txHash","hashId","blockNumber","txIndex","blockHash","blockTimestamp",type,venue,"from","to",value)
        SELECT ($1)."txId",($1)."txHash",($1)."hashId",($1)."blockNumber",($1)."txIndex",($1)."blockHash",($1)."blockTimestamp",($1).type,($1).venue,($1)."from",($1)."to",($1).value
        WHERE NOT EXISTS (SELECT FROM %1$s WHERE "txHash"=($1)."txHash" AND "hashId"=($1)."hashId"
            AND type=($1).type AND venue=($1).venue AND lower("from")=($1)."from" AND lower("to")=($1)."to"
            AND "txId" ~* ''^0x[0-9a-f]{64}-[0-9]+-[0-9]+$'')
        ON CONFLICT ("txId") DO NOTHING', events_table) USING ev;
    RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_market_listing_event(jsonb, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_market_listing_event(jsonb, boolean, boolean) TO service_role;
