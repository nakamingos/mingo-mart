-- Smaller indexes on events, to fit the database in the free plan's 500 MB: about 130 MB of them down
-- to 30. Results are the same.
--
-- 1. The recent-activity index held a copy of nearly every event's details, to answer without reading
--    the events themselves. It's sorted by time, and the newest events are few to read: the time is
--    enough.
-- 2. The two by item ended in the event's long id, only there to break ties. The one by type and item
--    doesn't need the time either: an item has a handful of events.

CREATE INDEX IF NOT EXISTS events_recent_idx ON public.events ("blockTimestamp" DESC)
    WHERE type <> 'HashNoLongerForSale' AND "to" <> '' AND "from" <> '';
CREATE INDEX IF NOT EXISTS events_hash_id_recent_idx ON public.events ("hashId", "blockTimestamp" DESC);
CREATE INDEX IF NOT EXISTS events_type_hash_id_idx ON public.events (type, "hashId");

DROP INDEX IF EXISTS public.events_recent_activity_order_idx;
DROP INDEX IF EXISTS public.events_hash_id_block_timestamp_tx_id_idx;
DROP INDEX IF EXISTS public.events_type_hash_id_block_timestamp_tx_id_idx;

-- fetch_group_events relied on the first: it always read the newest 5,000 events. Now it finds them the
-- way fetch_events does.

CREATE OR REPLACE FUNCTION public.fetch_group_events(p_limit integer, p_type text DEFAULT NULL::text, p_group text DEFAULT 'sub100'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text, "ethscriptionNumber" integer)
 LANGUAGE plpgsql
 STABLE
AS $function$
-- A group's Recent Activity: fetch_events for the group's items (collection_group_items) instead
-- of one collection's, with each item's ethscription number. In the same order (see fetch_events),
-- and found the same way, reading as little as it can:
-- - a small group (sub100, sub1k) goes item by item;
-- - a bigger one looks in the newest 500 events (of the type), then 5,000, ties at the edge
--   included, and answers from there if the group has enough (counted only that far);
-- - otherwise item by item.
-- Queries are built per call (EXECUTE) so they're planned for this group.
DECLARE
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_type_filter text := CASE WHEN p_type IS NULL THEN '' ELSE
        ' AND (e.type = ANY (string_to_array($1, '','')) OR (''AuctionSettled'' = ANY (string_to_array($1, '','')) AND e.type = ''HashBought'' AND e.venue = ''mingomart-auction''))' END;
    v_under bigint;
    v_window integer;
    v_cutoff timestamp with time zone;
    v_found integer;
BEGIN
    IF v_needed = 0 THEN
        RETURN;
    END IF;

    SELECT g.under INTO v_under FROM public.collection_groups g WHERE g.slug = p_group;

    IF v_under > 1000 THEN
        FOREACH v_window IN ARRAY ARRAY[500, 5000] LOOP
            EXECUTE format($q$
                SELECT e."blockTimestamp"
                FROM public.events e
                WHERE e.type <> 'HashNoLongerForSale'
                  AND e."to" <> ''
                  AND e."from" <> ''%s
                ORDER BY e."blockTimestamp" DESC
                OFFSET $2 LIMIT 1
            $q$, v_type_filter)
            INTO v_cutoff
            USING p_type, v_window - 1;

            IF v_cutoff IS NOT NULL THEN
                EXECUTE format($q$
                    SELECT count(*) FROM (
                        SELECT 1
                        FROM public.events e
                        INNER JOIN public.collection_group_items($2) gi ON gi."hashId" = e."hashId"
                        INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
                        WHERE e.type <> 'HashNoLongerForSale'
                          AND e."to" <> ''
                          AND e."from" <> ''%s
                          AND e."blockTimestamp" >= $3
                          AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
                        ORDER BY e."blockTimestamp" DESC
                        LIMIT $4
                    ) enough
                $q$, v_type_filter)
                INTO v_found
                USING p_type, p_group, v_cutoff, v_needed;
            END IF;

            IF v_cutoff IS NULL OR v_found >= v_needed THEN
                -- From the newest events (all of them, when there are fewer than the window)
                RETURN QUERY EXECUTE format($q$
                    SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId", gi.number
                    FROM public.events e
                    INNER JOIN public.collection_group_items($2) gi ON gi."hashId" = e."hashId"
                    INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
                    WHERE e.type <> 'HashNoLongerForSale'
                      AND e."to" <> ''
                      AND e."from" <> ''%s
                      AND e."blockTimestamp" >= COALESCE($3, '-infinity'::timestamp with time zone)
                      AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
                    ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
                    LIMIT $4 OFFSET $5
                $q$, v_type_filter)
                USING p_type, p_group, v_cutoff, p_limit, p_offset;
                RETURN;
            END IF;
        END LOOP;
    END IF;

    -- Item by item: each item's newest events, then the newest of those
    RETURN QUERY EXECUTE format($q$
        SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId", gi.number
        FROM public.collection_group_items($2) gi
        JOIN public.ethscriptions eg ON eg."hashId" = gi."hashId"
        CROSS JOIN LATERAL (
            SELECT e."hashId", e."from", e."to", e."blockTimestamp", e."txIndex", e.type, e.value, e.venue, e."txHash", e."txId"
            FROM public.events e
            WHERE e."hashId" = eg."hashId"
              AND e.type <> 'HashNoLongerForSale'
              AND e."to" <> ''
              AND e."from" <> ''%s
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT $3
        ) e
        ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
        LIMIT $4 OFFSET $5
    $q$, v_type_filter)
    USING p_type, p_group, v_needed, p_limit, p_offset;
END;
$function$;
