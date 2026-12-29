-- Advance one off-chain order and its optional public history event in the same transaction.
CREATE FUNCTION public.apply_opensea_listing_change(
    p_hash_id text, p_expected_order text, p_listing jsonb, p_event jsonb
)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $$
DECLARE
    listing public.listings := jsonb_populate_record(NULL::public.listings, p_listing);
    event public.events := jsonb_populate_record(NULL::public.events, p_event);
    affected bigint;
BEGIN
    IF p_listing IS NULL THEN
        DELETE FROM public.listings
        WHERE "hashId" = p_hash_id AND venue = 'opensea' AND "txHash" = p_expected_order;
    ELSIF p_expected_order IS NULL THEN
        INSERT INTO public.listings ("hashId", venue, "createdAt", "txHash", listed, "minValue", "listedBy", "toAddress", l2)
        VALUES (p_hash_id, 'opensea', listing."createdAt", listing."txHash", true, listing."minValue",
                listing."listedBy", '0x0000000000000000000000000000000000000000', false)
        ON CONFLICT ("hashId", venue) DO NOTHING;
    ELSE
        UPDATE public.listings
        SET "createdAt" = listing."createdAt", "txHash" = listing."txHash", listed = true,
            "minValue" = listing."minValue", "listedBy" = listing."listedBy",
            "toAddress" = '0x0000000000000000000000000000000000000000', l2 = false
        WHERE "hashId" = p_hash_id AND venue = 'opensea' AND "txHash" = p_expected_order;
    END IF;

    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected = 0 THEN RETURN false; END IF;

    IF p_event IS NOT NULL THEN
        IF event.venue IS DISTINCT FROM 'opensea' OR event."hashId" IS DISTINCT FROM p_hash_id
           OR event.type IS DISTINCT FROM (CASE WHEN p_listing IS NULL THEN 'HashNoLongerForSale' ELSE 'HashOffered' END)
           OR event."txHash" IS DISTINCT FROM coalesce(listing."txHash", p_expected_order)
           OR event."blockNumber" IS NOT NULL THEN
            RAISE EXCEPTION 'OpenSea history event does not match the listing change';
        END IF;
        INSERT INTO public.events ("txId", "txHash", "hashId", "blockNumber", "txIndex", "blockHash",
                                  "blockTimestamp", type, venue, "from", "to", value)
        VALUES (event."txId", event."txHash", event."hashId", event."blockNumber", event."txIndex",
                event."blockHash", event."blockTimestamp", event.type, event.venue, event."from", event."to", event.value)
        ON CONFLICT ("txId") DO NOTHING;
    END IF;
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_opensea_listing_change(text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_opensea_listing_change(text, text, jsonb, jsonb) TO service_role;
