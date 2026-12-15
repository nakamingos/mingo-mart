-- The home page's collections table shows how each collection's floor changed over 24 hours, 7
-- days and 30 days (fetch_home's 'floorThen'; nothing for All).
--
-- collection_floor_history has each collection's floor every hour, as fetch_home has it (Mingo
-- Mart's listings, other markets' it can buy, OpenSea's of wrapped items; bundles left out), from
-- record_collection_floors, run by pg_cron at the top of each hour. Kept 35 days.
--
-- The 30 days before it started are rebuilt from listing events (rebuilt = true): an item was for
-- sale from its HashOffered until its next offer, delisting, sale or transfer, at the offered
-- price; an offer nothing came after, only if it's still listed. Approximate: OpenSea listings are
-- left out (their cancellations aren't recorded), and listings that were voided without an event
-- (old EtherPhunks ones) count until the item next moved.
--
-- fetch_home also gets the Early Inscriptions bars ('early', from 20261215010000_collection_groups)
-- and keeps the items' hash ids in for_sale for them.

CREATE TABLE IF NOT EXISTS public.collection_floor_history (
    slug text NOT NULL,
    at timestamptz NOT NULL,
    -- In ETH; null when nothing was for sale
    floor numeric,
    -- Worked out afterwards from listing events, not recorded at the time
    rebuilt boolean NOT NULL DEFAULT false,
    PRIMARY KEY (slug, at)
);

ALTER TABLE public.collection_floor_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.collection_floor_history;
CREATE POLICY "Enable read access for all users" ON public.collection_floor_history FOR SELECT USING (true);
REVOKE ALL ON TABLE public.collection_floor_history FROM anon, authenticated;
GRANT SELECT ON TABLE public.collection_floor_history TO anon, authenticated;
GRANT ALL ON TABLE public.collection_floor_history TO service_role;

-- This hour's floors, as the home page has them
CREATE OR REPLACE FUNCTION public.record_collection_floors()
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path = public
AS $function$
    INSERT INTO public.collection_floor_history (slug, at, floor)
    SELECT c ->> 'slug', date_trunc('hour', now()), (c ->> 'floor')::numeric
    FROM json_array_elements(public.fetch_home() -> 'collections') c
    ON CONFLICT (slug, at) DO UPDATE SET floor = EXCLUDED.floor, rebuilt = false;

    DELETE FROM public.collection_floor_history WHERE at < now() - interval '35 days';
$function$;

REVOKE ALL ON FUNCTION public.record_collection_floors() FROM PUBLIC, anon, authenticated;

-- The past 30 days, hour by hour, from listing events
WITH offered AS (
    SELECT DISTINCT e."hashId" FROM public.events e WHERE e.type = 'HashOffered'
),
item_events AS (
    SELECT e."hashId", es.slug, e.type, e.venue, e.value, e."blockTimestamp" AS at,
           LEAD(e."blockTimestamp") OVER (
               PARTITION BY e."hashId" ORDER BY e."blockTimestamp", e."txIndex", e."txId"
           ) AS next_at,
           -- Still listed there today (for an offer nothing came after)
           EXISTS (
               SELECT 1 FROM public.listings l
               WHERE l."hashId" = e."hashId"
                 AND l.venue = e.venue
                 AND l."toAddress" = '0x0000000000000000000000000000000000000000'
           ) AS still_listed
    FROM offered o
    JOIN public.events e ON e."hashId" = o."hashId"
    JOIN public.ethscriptions es ON es."hashId" = e."hashId"
    JOIN public.collections c ON c.slug = es.slug AND c.active
    WHERE e.type IN ('HashOffered', 'HashNoLongerForSale', 'HashBought', 'transfer')
),
-- Each listing while it lasted, if that was in the past 30 days. An offer nothing came after counts
-- only if it's still listed: old EtherPhunks listings were voided without a delisting event.
listed AS MATERIALIZED (
    SELECT slug, value::numeric / 1e18 AS price, at AS listed_at, COALESCE(next_at, 'infinity'::timestamptz) AS until
    FROM item_events
    WHERE type = 'HashOffered'
      AND venue IS DISTINCT FROM 'opensea'
      AND value ~ '^[0-9]+$'
      AND value::numeric > 0
      AND (next_at IS NOT NULL OR still_listed)
      AND COALESCE(next_at, 'infinity'::timestamptz) > now() - interval '30 days'
),
hours AS MATERIALIZED (
    SELECT generate_series(
        date_trunc('hour', now()) - interval '30 days',
        date_trunc('hour', now()) - interval '1 hour',
        interval '1 hour'
    ) AS at
),
floors AS (
    SELECT l.slug, h.at, MIN(l.price) AS floor
    FROM listed l
    JOIN hours h ON h.at >= l.listed_at AND h.at < l.until
    GROUP BY l.slug, h.at
)
INSERT INTO public.collection_floor_history (slug, at, floor, rebuilt)
SELECT c.slug, h.at, f.floor, true
FROM hours h
CROSS JOIN public.collections c
LEFT JOIN floors f ON f.slug = c.slug AND f.at = h.at
WHERE c.active
ON CONFLICT (slug, at) DO NOTHING;

-- Every hour, on the hour
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.schedule('record-collection-floors', '0 * * * *', 'SELECT public.record_collection_floors()');

-- fetch_home: the home page, as 20261215000000_home_page.sql, with the Early Inscriptions bars
-- ('early': each group's items for sale and floor), the floors 24 hours, 7 days and 30 days ago
-- ('floorThen'), and items' hash ids kept in for_sale

CREATE OR REPLACE FUNCTION public.fetch_home()
 RETURNS json
 LANGUAGE sql
 STABLE
 SET work_mem = '8MB'
AS $function$
    WITH ranges(key, span) AS (
        VALUES ('24h', interval '24 hours'), ('7d', interval '7 days'), ('30d', interval '30 days'), ('all', NULL::interval)
    ),
    -- Materialized so it reads the (slug, hashId) index, not every item row
    items AS MATERIALIZED (
        SELECT es."hashId", es.slug
        FROM public.collections c
        JOIN public.ethscriptions es ON es.slug = c.slug
        WHERE c.active
    ),
    sales AS MATERIALIZED (
        SELECT e."hashId", e."value"::numeric / 1e18 AS value, e."blockTimestamp" AS ts, e."txHash", e.type, i.slug
        FROM public.events e
        JOIN items i ON i."hashId" = e."hashId"
        WHERE (
            e.type = 'HashBought'
            OR (
                e.type = 'transfer'
                AND e."value"::numeric != 0
                AND NOT EXISTS (
                    SELECT 1 FROM public.events s
                    WHERE s.type = 'HashBought'
                      AND s."hashId" = e."hashId"
                      AND s."blockTimestamp" = e."blockTimestamp"
                      AND s."txHash" = e."txHash"
                )
            )
        )
    ),
    -- Each collection's volume, sales and biggest sale in each range, in one pass
    totals AS (
        SELECT s.slug, r.key, SUM(s.value) AS volume, COUNT(*) AS sales, MAX(s.value) AS top
        FROM sales s
        JOIN ranges r ON r.span IS NULL OR s.ts > now() - r.span
        GROUP BY s.slug, r.key
    ),
    -- The sale that was each collection's biggest in each range (the newest, if tied)
    collection_tops AS (
        SELECT t.slug, t.key, t."hashId", t.value, es."tokenId", es.sha
        FROM (
            SELECT DISTINCT ON (tt.slug, tt.key) tt.slug, tt.key, s."hashId", s.value
            FROM totals tt
            JOIN ranges r ON r.key = tt.key
            JOIN sales s ON s.slug = tt.slug AND s.value = tt.top AND (r.span IS NULL OR s.ts > now() - r.span)
            ORDER BY tt.slug, tt.key, s.ts DESC
        ) t
        JOIN public.ethscriptions es ON es."hashId" = t."hashId"
    ),
    -- For sale: Mingo Mart's listing first, else another market's or OpenSea's
    ours AS (
        SELECT l."hashId", l."minValue"::numeric AS price
        FROM public.listings l
        WHERE l.venue = 'mingomart-market'
          AND l."toAddress" = '0x0000000000000000000000000000000000000000'
    ),
    venues AS (
        SELECT x."hashId", MIN(x."minValue"::numeric) AS price
        FROM public.listings x
        JOIN public.ethscriptions p ON p."hashId" = x."hashId"
        JOIN public.escrow_contracts c ON c.address = p.owner AND c.venue = x.venue
        WHERE x."listedBy" = p."prevOwner"
          AND x."toAddress" = '0x0000000000000000000000000000000000000000'
          AND x.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
        GROUP BY x."hashId"
    ),
    opensea AS (
        SELECT x."hashId", MIN(x."minValue"::numeric) AS price,
               MAX(public.wrapped_bundle_size(w."wrapperContract", w."wrapperTokenId")) AS bundle_size
        FROM public.listings x
        JOIN public.wrapped_ethscriptions w
          ON w."hashId" = x."hashId" AND w.active AND w."wrappedOwner" = x."listedBy"
        JOIN public.ethscriptions p ON p."hashId" = x."hashId" AND p.owner = w."vaultAddress"
        WHERE x.venue = 'opensea'
          AND x."toAddress" = '0x0000000000000000000000000000000000000000'
        GROUP BY x."hashId"
    ),
    -- One row per item, from the first source that has it
    for_sale AS (
        SELECT f."hashId", i.slug, f.price, f.bundle
        FROM (
            SELECT DISTINCT ON (u."hashId") u."hashId", u.price, u.bundle
            FROM (
                SELECT "hashId", price, 1 AS source, false AS bundle FROM ours
                UNION ALL
                SELECT "hashId", price, 2, false FROM venues
                UNION ALL
                SELECT "hashId", price, 3, COALESCE(bundle_size, 1) > 1 FROM opensea
            ) u
            ORDER BY u."hashId", u.source
        ) f
        JOIN items i ON i."hashId" = f."hashId"
    ),
    listed AS (
        SELECT slug, COUNT(*) AS listed, MIN(price) FILTER (WHERE NOT bundle) / 1e18 AS floor
        FROM for_sale
        WHERE price != 0
        GROUP BY slug
    ),
    recent AS (
        SELECT r.*, es."tokenId", es.sha
        FROM (
            SELECT s.*
            FROM sales s
            ORDER BY s.ts DESC, s."txHash"
            LIMIT 50
        ) r
        JOIN public.ethscriptions es ON es."hashId" = r."hashId"
    )
    SELECT json_build_object(
        'collections', COALESCE((
            SELECT json_agg(json_build_object(
                'slug', c.slug,
                'listed', COALESCE(l.listed, 0),
                'floor', l.floor,
                -- The floor 24 hours, 7 days and 30 days ago (null when nothing was for sale then, or
                -- it isn't known): the latest hourly record at or before then, if it's within 3 hours
                'floorThen', (
                    SELECT json_object_agg(r.key, (
                        SELECT h.floor
                        FROM public.collection_floor_history h
                        WHERE h.slug = c.slug
                          AND h.at <= now() - r.span
                          AND h.at > now() - r.span - interval '3 hours'
                        ORDER BY h.at DESC
                        LIMIT 1
                    ))
                    FROM ranges r
                    WHERE r.span IS NOT NULL
                ),
                'ranges', (
                    SELECT json_object_agg(r.key, json_build_object(
                        'volume', COALESCE(t.volume, 0),
                        'sales', COALESCE(t.sales, 0),
                        'topSale', CASE WHEN ct."hashId" IS NULL THEN NULL ELSE json_build_object(
                            'hashId', ct."hashId", 'tokenId', ct."tokenId", 'sha', ct.sha, 'value', ct.value
                        ) END
                    ))
                    FROM ranges r
                    LEFT JOIN totals t ON t.slug = c.slug AND t.key = r.key
                    LEFT JOIN collection_tops ct ON ct.slug = c.slug AND ct.key = r.key
                ),
                -- Its 12 latest sales
                'recentSales', COALESCE((
                    SELECT json_agg(json_build_object('hashId', lt."hashId", 'sha', es.sha) ORDER BY lt.ts DESC)
                    FROM (
                        SELECT s."hashId", s.ts FROM sales s
                        WHERE s.slug = c.slug
                        ORDER BY s.ts DESC
                        LIMIT 12
                    ) lt
                    JOIN public.ethscriptions es ON es."hashId" = lt."hashId"
                ), '[]'::json)
            ) ORDER BY c.id)
            FROM public.collections c
            LEFT JOIN listed l ON l.slug = c.slug
            WHERE c.active
        ), '[]'::json),
        'recentSales', COALESCE((
            SELECT json_agg(json_build_object(
                'hashId', r."hashId", 'tokenId', r."tokenId", 'sha', r.sha, 'slug', r.slug,
                'value', r.value, 'blockTimestamp', r.ts, 'txHash', r."txHash",
                'from', ev."from", 'to', ev."to"
            ) ORDER BY r.ts DESC, r."txHash")
            FROM recent r
            LEFT JOIN LATERAL (
                SELECT e."from", e."to"
                FROM public.events e
                WHERE e."hashId" = r."hashId" AND e."txHash" = r."txHash" AND e.type = r.type
                LIMIT 1
            ) ev ON true
        ), '[]'::json),
        -- The 16 biggest sales in each range (the newest first, if tied)
        'topSales', (
            SELECT json_object_agg(r.key, COALESCE((
                SELECT json_agg(json_build_object(
                    'hashId', t."hashId", 'tokenId', es."tokenId", 'sha', es.sha, 'slug', t.slug,
                    'value', t.value, 'blockTimestamp', t.ts
                ) ORDER BY t.value DESC, t.ts DESC)
                FROM (
                    SELECT s."hashId", s.slug, s.value, s.ts FROM sales s
                    WHERE r.span IS NULL OR s.ts > now() - r.span
                    ORDER BY s.value DESC, s.ts DESC
                    LIMIT 16
                ) t
                JOIN public.ethscriptions es ON es."hashId" = t."hashId"
            ), '[]'::json))
            FROM ranges r
        ),
        'auctions', COALESCE((
            SELECT json_agg(json_build_object(
                'auctionId', a."auctionId", 'hashId', a."hashId", 'tokenId', es."tokenId", 'sha', es.sha,
                'slug', es.slug, 'amount', a.amount, 'reservePrice', a."reservePrice",
                'startTime', a."startTime", 'endTime', a."endTime", 'settled', a.settled,
                'minBidIncrementPercentage', a."minBidIncrementPercentage",
                'bids', (
                    SELECT COUNT(*) FROM public."auctionBids" b
                    WHERE b."auctionHouse" = a."auctionHouse" AND b."auctionId" = a."auctionId"
                )
            ) ORDER BY a."endTime" NULLS LAST, a."createdAt")
            FROM public.auctions a
            JOIN public.ethscriptions es ON es."hashId" = a."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active
            WHERE NOT a.settled
        ), '[]'::json),
        -- Newest first; read from the newest end of the events' recent-activity index
        'inscriptions', COALESCE((
            SELECT json_agg(json_build_object(
                'hashId', i."hashId", 'tokenId', i."tokenId", 'sha', i.sha, 'slug', i.slug,
                'blockTimestamp', i."blockTimestamp", 'txHash', i."txHash", 'from', i."from", 'to', i."to"
            ) ORDER BY i."blockTimestamp" DESC, i."txId")
            FROM (
                SELECT e."hashId", e."blockTimestamp", e."txHash", e."txId", e."from", e."to",
                       es."tokenId", es.sha, es.slug
                FROM public.events e
                JOIN public.ethscriptions es ON es."hashId" = e."hashId"
                JOIN public.collections c ON c.slug = es.slug AND c.active
                WHERE e.type = 'created' AND e."to" <> '' AND e."from" <> ''
                ORDER BY e."blockTimestamp" DESC, e."txId"
                LIMIT 21
            ) i
        ), '[]'::json),
        -- Early Inscriptions: each group's items for sale (from for_sale, so only active
        -- collections'), and its floor
        'early', COALESCE((
            SELECT json_agg(json_build_object(
                'slug', g.slug, 'under', g.under, 'listed', s.listed, 'floor', s.floor
            ) ORDER BY g.under)
            FROM public.collection_groups g
            CROSS JOIN LATERAL (
                SELECT COUNT(*) FILTER (WHERE f.price != 0) AS listed,
                       MIN(f.price) FILTER (WHERE f.price != 0 AND NOT f.bundle) / 1e18 AS floor
                FROM for_sale f
                JOIN public.early_items ei ON ei."hashId" = f."hashId"
                WHERE (ei.block, ei.tx_index) < (g.block, g.tx_index)
            ) s
        ), '[]'::json)
    );
$function$;
