-- Collection activity on the For Sale and All pages: everything that happened to a collection's (or a
-- collection group's) items, newest first.
--
-- It reads the same two indexes as Recent Activity. They left out withdrawn offers, about 1% of the
-- events: now they have them (some 40 kB more), and Recent Activity leaves them out itself.

CREATE INDEX IF NOT EXISTS events_recent_new_idx ON public.events ("blockTimestamp" DESC)
    WHERE "to" <> '' AND "from" <> '';
CREATE INDEX IF NOT EXISTS events_type_recent_new_idx ON public.events (type, "blockTimestamp" DESC)
    WHERE "to" <> '' AND "from" <> '';

DROP INDEX IF EXISTS public.events_recent_idx;
DROP INDEX IF EXISTS public.events_type_recent_idx;

ALTER INDEX public.events_recent_new_idx RENAME TO events_recent_idx;
ALTER INDEX public.events_type_recent_new_idx RENAME TO events_type_recent_idx;

-- fetch_events and fetch_group_events: unchanged, but for how far back their newest 500 or 5,000
-- events go. That counts withdrawn offers too now, so it's still answered from the index alone; the
-- events they return still leave them out.

CREATE OR REPLACE FUNCTION public.fetch_events(p_limit integer, p_type text DEFAULT NULL::text, p_collection_slug text DEFAULT 'ethereum-phunks'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text)
 LANGUAGE plpgsql
 STABLE
AS $function$
-- Recent Activity, newest first. Within a block, the later transaction first; within a
-- transaction, item by item (one transaction can buy several), each item's transfer before its
-- sale, so read oldest to newest it's bought, then transferred.
--
-- Events don't carry their collection, so it reads as little as it can (the database has little
-- memory, and every page it reads cold costs time):
-- - a collection of up to 2000 items goes item by item (24px: 6 lookups);
-- - a bigger one looks in the newest 500 events (of the type), then 5,000, ties at the edge
--   included, and answers from there if the collection has enough;
-- - otherwise item by item.
-- Queries are built per call (EXECUTE) so they're planned for this collection.
DECLARE
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_type_filter text := CASE WHEN p_type IS NULL THEN '' ELSE
        ' AND (e.type = ANY (string_to_array($1, '','')) OR (''AuctionSettled'' = ANY (string_to_array($1, '','')) AND e.type = ''HashBought'' AND e.venue = ''mingomart-auction''))' END;
    v_items bigint;
    v_window integer;
    v_cutoff timestamp with time zone;
    v_found integer;
BEGIN
    IF v_needed = 0 THEN
        RETURN;
    END IF;

    SELECT NULLIF(c.supply, 0) INTO v_items FROM public.collections c WHERE c.slug = p_collection_slug;

    IF v_items IS NULL OR v_items > 2000 THEN
        FOREACH v_window IN ARRAY ARRAY[500, 5000] LOOP
            EXECUTE format($q$
                SELECT e."blockTimestamp"
                FROM public.events e
                WHERE e."to" <> ''
          AND e."from" <> ''%s
                ORDER BY e."blockTimestamp" DESC
                OFFSET $2 LIMIT 1
            $q$, v_type_filter)
            INTO v_cutoff
            USING p_type, v_window - 1;

            IF v_cutoff IS NULL THEN
                -- Fewer events than the window: answer from all of them
                RETURN QUERY EXECUTE format($q$
            SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId"
            FROM public.events e
            INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
            WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
              AND e."blockTimestamp" >= COALESCE($3, '-infinity'::timestamp with time zone)
              AND eg.slug = $2
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT $4 OFFSET $5
                $q$, v_type_filter)
                USING p_type, p_collection_slug, NULL::timestamp with time zone, p_limit, p_offset;
                RETURN;
            END IF;

            EXECUTE format($q$
                SELECT count(*)
                FROM public.events e
                INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
                WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
                  AND e."blockTimestamp" >= $3
                  AND eg.slug = $2
                  AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
            $q$, v_type_filter)
            INTO v_found
            USING p_type, p_collection_slug, v_cutoff;

            IF v_found >= v_needed THEN
                RETURN QUERY EXECUTE format($q$
            SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId"
            FROM public.events e
            INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
            WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
              AND e."blockTimestamp" >= COALESCE($3, '-infinity'::timestamp with time zone)
              AND eg.slug = $2
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT $4 OFFSET $5
                $q$, v_type_filter)
                USING p_type, p_collection_slug, v_cutoff, p_limit, p_offset;
                RETURN;
            END IF;
        END LOOP;
    END IF;

    -- Item by item: each item's newest events, then the newest of those
    RETURN QUERY EXECUTE format($q$
        SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId"
        FROM public.ethscriptions eg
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
        WHERE eg.slug = $2
        ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
        LIMIT $4 OFFSET $5
    $q$, v_type_filter)
    USING p_type, p_collection_slug, v_needed, p_limit, p_offset;
END;
$function$;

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
                WHERE e."to" <> ''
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

-- fetch_collection_activity: a page of a collection's events (p_slug), or of a collection group's
-- (p_group, with each item's ethscription number). In the order of the other activity lists, and found
-- the way fetch_events finds them: in the newest 500 events, then 5,000, then item by item.
--
-- p_kinds (a comma-separated list; none is all of them) picks from: bought, offered, offer-withdrawn,
-- auction (also items sold at auction), transfer, created, wrapped, unwrapped, escrow (into a market's
-- escrow) and withdrawn (back out of it unsold). wrapTokens as in fetch_wallet_activity.

CREATE OR REPLACE FUNCTION public.fetch_collection_activity(
    p_slug text DEFAULT NULL::text,
    p_group text DEFAULT NULL::text,
    p_kinds text DEFAULT NULL::text,
    p_limit integer DEFAULT 100,
    p_offset integer DEFAULT 0
)
RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockNumber" bigint, "blockTimestamp" timestamp with time zone, type text, kind text, value text, venue text, slug text, sha text, "txHash" text, "txId" text, "ethscriptionNumber" integer, "wrapTokens" text[])
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE
    v_kinds text[] := string_to_array(NULLIF(p_kinds, ''), ',');
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_types text[];
    -- The items: $1 is the collection or group
    v_items text := CASE WHEN p_group IS NOT NULL
        THEN 'public.collection_group_items($1) gi JOIN public.ethscriptions es ON es."hashId" = gi."hashId"'
        ELSE 'public.ethscriptions es' END;
    v_of_items text := CASE WHEN p_group IS NOT NULL THEN 'true' ELSE 'es.slug = $1' END;
    v_number text := CASE WHEN p_group IS NOT NULL THEN 'gi.number' ELSE 'NULL::integer' END;
    v_kind text := $q$CASE
        WHEN e.type = 'HashBought' THEN 'bought'
        WHEN e.type = 'HashOffered' THEN 'offered'
        WHEN e.type = 'HashNoLongerForSale' THEN 'offer-withdrawn'
        WHEN e.type LIKE 'Auction%' THEN 'auction'
        WHEN e.type <> 'transfer' THEN e.type
        WHEN EXISTS (SELECT 1 FROM public.escrow_contracts x WHERE x.address = e."to") THEN 'escrow'
        WHEN COALESCE(e.value, '0') = '0'
            AND EXISTS (SELECT 1 FROM public.escrow_contracts x WHERE x.address = e."from")
            AND NOT EXISTS (
                SELECT 1 FROM public.events b
                WHERE b."hashId" = e."hashId" AND b."txHash" = e."txHash" AND b.type = 'HashBought'
            ) THEN 'withdrawn'
        ELSE 'transfer'
    END$q$;
    v_picked text := '';
    v_order text := 'e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = ''HashBought'') ASC, e."txId" ASC';
    v_big boolean;
    v_window integer;
    v_cutoff timestamp with time zone;
    v_found integer;
    v_from text;
BEGIN
    IF v_needed = 0 OR (p_slug IS NULL AND p_group IS NULL) THEN
        RETURN;
    END IF;

    IF v_kinds IS NOT NULL THEN
        v_picked := format(
            ' AND (%s = ANY ($2) OR (''auction'' = ANY ($2) AND e.type = ''HashBought'' AND e.venue = ''mingomart-auction''))',
            v_kind
        );
        -- Only the picked kinds' types, so a rare one is found in its own newest events. Most of them
        -- picked: the newest events of any type are nearly all it.
        IF NOT v_kinds @> ARRAY['transfer', 'created'] THEN
            SELECT array_agg(DISTINCT t.type) INTO v_types
            FROM unnest(v_kinds) k
            CROSS JOIN LATERAL unnest(CASE k
                WHEN 'bought' THEN ARRAY['HashBought']
                WHEN 'offered' THEN ARRAY['HashOffered']
                WHEN 'offer-withdrawn' THEN ARRAY['HashNoLongerForSale']
                WHEN 'auction' THEN ARRAY['AuctionCreated', 'AuctionBid', 'AuctionExtended', 'AuctionSettled', 'HashBought']
                WHEN 'escrow' THEN ARRAY['transfer']
                WHEN 'withdrawn' THEN ARRAY['transfer']
                ELSE ARRAY[k]
            END) t(type);
            v_picked := ' AND e.type = ANY ($3)' || v_picked;
        END IF;
    END IF;

    IF p_group IS NOT NULL THEN
        SELECT g.under > 1000 INTO v_big FROM public.collection_groups g WHERE g.slug = p_group;
    ELSE
        SELECT COALESCE(NULLIF(c.supply, 0) > 2000, true) INTO v_big FROM public.collections c WHERE c.slug = p_slug;
    END IF;

    IF v_big THEN
        FOREACH v_window IN ARRAY ARRAY[500, 5000] LOOP
            EXECUTE 'SELECT e."blockTimestamp" FROM public.events e WHERE e."to" <> '''' AND e."from" <> '''''
                || CASE WHEN v_types IS NULL THEN '' ELSE ' AND e.type = ANY ($1)' END
                || ' ORDER BY e."blockTimestamp" DESC OFFSET $2 LIMIT 1'
            INTO v_cutoff
            USING v_types, v_window - 1;

            v_from := format(
                'public.events e JOIN %s ON es."hashId" = e."hashId" WHERE %s AND e."to" <> '''' AND e."from" <> ''''
                    AND e."blockTimestamp" >= COALESCE($4, ''-infinity''::timestamp with time zone)%s',
                CASE WHEN p_group IS NOT NULL
                    THEN 'public.collection_group_items($1) gi ON gi."hashId" = e."hashId" JOIN public.ethscriptions es'
                    ELSE 'public.ethscriptions es' END,
                v_of_items, v_picked
            );
            -- Fewer events than the window: all of them, so what's there is the answer
            EXIT WHEN v_cutoff IS NULL;

            EXECUTE 'SELECT count(*) FROM (SELECT 1 FROM ' || v_from || ' LIMIT $5) enough'
            INTO v_found
            USING COALESCE(p_group, p_slug), v_kinds, v_types, v_cutoff, v_needed;
            EXIT WHEN v_found >= v_needed;
            v_from := NULL;
        END LOOP;
    END IF;

    -- Item by item: each item's newest events, then the newest of those
    v_from := COALESCE(v_from, format(
        '%s CROSS JOIN LATERAL (
            SELECT e.* FROM public.events e
            WHERE e."hashId" = es."hashId" AND e."to" <> '''' AND e."from" <> ''''%s
            ORDER BY %s
            LIMIT $5
        ) e WHERE %s',
        v_items, v_picked, v_order, v_of_items
    ));

    RETURN QUERY EXECUTE format($q$
        WITH page AS (
            SELECT e.*, es."tokenId", es.sha, es.slug, %1$s AS number, %2$s AS kind
            FROM %3$s
            ORDER BY %4$s
            LIMIT $6 OFFSET $7
        )
        SELECT e."hashId", e."from", e."to", e."tokenId", e."blockNumber", e."blockTimestamp", e.type, e.kind, e.value, e.venue,
            e.slug, e.sha, e."txHash", e."txId", e.number,
            (
                SELECT array_agg(w."wrapperContract" || ':' || w."wrapperTokenId")
                FROM public.wrapped_ethscriptions w
                WHERE w."hashId" = e."hashId"
                  AND (e."blockNumber" IS NULL OR w."wrappedAtBlock" IS NULL OR w."wrappedAtBlock" <= e."blockNumber")
                  AND (e."blockNumber" IS NULL OR w."unwrappedAtBlock" IS NULL OR w."unwrappedAtBlock" >= e."blockNumber")
            )
        FROM page e
        ORDER BY %4$s
    $q$, v_number, v_kind, v_from, v_order)
    USING COALESCE(p_group, p_slug), v_kinds, v_types, v_cutoff, v_needed, p_limit, p_offset;
END;
$function$;

-- Sepolia's: few events, and no collection groups
CREATE OR REPLACE FUNCTION public.fetch_collection_activity_sepolia(
    p_slug text DEFAULT NULL::text,
    p_kinds text DEFAULT NULL::text,
    p_limit integer DEFAULT 100,
    p_offset integer DEFAULT 0
)
RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockNumber" bigint, "blockTimestamp" timestamp with time zone, type text, kind text, value text, venue text, slug text, sha text, "txHash" text, "txId" text, "ethscriptionNumber" integer, "wrapTokens" text[])
LANGUAGE sql
STABLE
AS $function$
    SELECT e."hashId", e."from", e."to", es."tokenId", e."blockNumber", e."blockTimestamp", e.type, k.kind, e.value, e.venue,
        es.slug, es.sha, e."txHash", e."txId", NULL::integer,
        (
            SELECT array_agg(w."wrapperContract" || ':' || w."wrapperTokenId")
            FROM public.wrapped_ethscriptions_sepolia w
            WHERE w."hashId" = e."hashId"
              AND (e."blockNumber" IS NULL OR w."wrappedAtBlock" IS NULL OR w."wrappedAtBlock" <= e."blockNumber")
              AND (e."blockNumber" IS NULL OR w."unwrappedAtBlock" IS NULL OR w."unwrappedAtBlock" >= e."blockNumber")
        )
    FROM public.ethscriptions_sepolia es
    JOIN public.events_sepolia e ON e."hashId" = es."hashId"
    CROSS JOIN LATERAL (
        SELECT CASE
            WHEN e.type = 'HashBought' THEN 'bought'
            WHEN e.type = 'HashOffered' THEN 'offered'
            WHEN e.type = 'HashNoLongerForSale' THEN 'offer-withdrawn'
            WHEN e.type LIKE 'Auction%' THEN 'auction'
            WHEN e.type <> 'transfer' THEN e.type
            WHEN EXISTS (SELECT 1 FROM public.escrow_contracts_sepolia x WHERE x.address = e."to") THEN 'escrow'
            WHEN COALESCE(e.value, '0') = '0'
                AND EXISTS (SELECT 1 FROM public.escrow_contracts_sepolia x WHERE x.address = e."from")
                AND NOT EXISTS (
                    SELECT 1 FROM public.events_sepolia b
                    WHERE b."hashId" = e."hashId" AND b."txHash" = e."txHash" AND b.type = 'HashBought'
                ) THEN 'withdrawn'
            ELSE 'transfer'
        END AS kind
    ) k
    WHERE es.slug = p_slug AND e."to" <> '' AND e."from" <> ''
      AND (
          NULLIF(p_kinds, '') IS NULL
          OR k.kind = ANY (string_to_array(p_kinds, ','))
          OR (e.venue = 'mingomart-auction' AND e.type = 'HashBought' AND 'auction' = ANY (string_to_array(p_kinds, ',')))
      )
    ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
    LIMIT p_limit OFFSET p_offset;
$function$;
