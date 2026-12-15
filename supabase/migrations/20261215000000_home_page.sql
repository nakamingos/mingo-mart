-- fetch_home: everything the home page shows, in one call.
--
--   collections  every active collection: what's for sale (listed, and the floor, which leaves out
--                bundles), its volume, sales and top sale in each range (24h, 7d, 30d, all), and
--                its 12 latest sales (the faded row in the collections table)
--   recentSales  the 50 latest sales across all collections (the Live tab; Recent Sales, 24 at a time)
--   topSales     the 16 biggest sales across all collections in each range (the Top Sales tab)
--   auctions     unsettled auctions, with how many bids each has (the page shows the live ones)
--   inscriptions the 21 newest items across all collections, by when they were inscribed (their
--                "created" events; the Inscriptions tab's 3 × 7 grid)
--
-- Sales are counted like fetch_collection_stats and fetch_top_sales: sale events, plus transfers
-- that carried ETH and have no sale event in the same transaction. They come from two small
-- indexes, events_sales_idx (every collection's sales) and ethscriptions_slug_hash_id_idx (which
-- collection each item is in); items' numbers and images are read only for the sales shown, so
-- neither big table is read through. Every step after that works on small sets (one pass for the
-- totals, top-N picks rather than full sorts), and the function gets 8 MB of working memory, so
-- the ~20k sales stay in memory instead of spilling to disk (the free plan's default is 2 MB).
--
-- What's for sale matches the For Sale grid (fetch_ethscriptions_with_listings_and_bids): Mingo
-- Mart's listings, other markets' that Mingo Mart can buy, and OpenSea's listings of
-- Emblem-wrapped items. Values are in ETH.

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
        SELECT i.slug, f.price, f.bundle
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
        ), '[]'::json)
    );
$function$;

CREATE OR REPLACE FUNCTION public.fetch_home_sepolia()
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
        FROM public.collections_sepolia c
        JOIN public.ethscriptions_sepolia es ON es.slug = c.slug
        WHERE c.active
    ),
    sales AS MATERIALIZED (
        SELECT e."hashId", e."value"::numeric / 1e18 AS value, e."blockTimestamp" AS ts, e."txHash", e.type, i.slug
        FROM public.events_sepolia e
        JOIN items i ON i."hashId" = e."hashId"
        WHERE (
            e.type = 'HashBought'
            OR (
                e.type = 'transfer'
                AND e."value"::numeric != 0
                AND NOT EXISTS (
                    SELECT 1 FROM public.events_sepolia s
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
        JOIN public.ethscriptions_sepolia es ON es."hashId" = t."hashId"
    ),
    -- For sale: Mingo Mart's listing first, else another market's or OpenSea's
    ours AS (
        SELECT l."hashId", l."minValue"::numeric AS price
        FROM public.listings_sepolia l
        WHERE l.venue = 'mingomart-market'
          AND l."toAddress" = '0x0000000000000000000000000000000000000000'
    ),
    venues AS (
        SELECT x."hashId", MIN(x."minValue"::numeric) AS price
        FROM public.listings_sepolia x
        JOIN public.ethscriptions_sepolia p ON p."hashId" = x."hashId"
        JOIN public.escrow_contracts_sepolia c ON c.address = p.owner AND c.venue = x.venue
        WHERE x."listedBy" = p."prevOwner"
          AND x."toAddress" = '0x0000000000000000000000000000000000000000'
          AND x.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
        GROUP BY x."hashId"
    ),
    opensea AS (
        SELECT x."hashId", MIN(x."minValue"::numeric) AS price,
               MAX(public.wrapped_bundle_size_sepolia(w."wrapperContract", w."wrapperTokenId")) AS bundle_size
        FROM public.listings_sepolia x
        JOIN public.wrapped_ethscriptions_sepolia w
          ON w."hashId" = x."hashId" AND w.active AND w."wrappedOwner" = x."listedBy"
        JOIN public.ethscriptions_sepolia p ON p."hashId" = x."hashId" AND p.owner = w."vaultAddress"
        WHERE x.venue = 'opensea'
          AND x."toAddress" = '0x0000000000000000000000000000000000000000'
        GROUP BY x."hashId"
    ),
    -- One row per item, from the first source that has it
    for_sale AS (
        SELECT i.slug, f.price, f.bundle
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
        JOIN public.ethscriptions_sepolia es ON es."hashId" = r."hashId"
    )
    SELECT json_build_object(
        'collections', COALESCE((
            SELECT json_agg(json_build_object(
                'slug', c.slug,
                'listed', COALESCE(l.listed, 0),
                'floor', l.floor,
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
                    JOIN public.ethscriptions_sepolia es ON es."hashId" = lt."hashId"
                ), '[]'::json)
            ) ORDER BY c.id)
            FROM public.collections_sepolia c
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
                FROM public.events_sepolia e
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
                JOIN public.ethscriptions_sepolia es ON es."hashId" = t."hashId"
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
                    SELECT COUNT(*) FROM public."auctionBids_sepolia" b
                    WHERE b."auctionHouse" = a."auctionHouse" AND b."auctionId" = a."auctionId"
                )
            ) ORDER BY a."endTime" NULLS LAST, a."createdAt")
            FROM public.auctions_sepolia a
            JOIN public.ethscriptions_sepolia es ON es."hashId" = a."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active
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
                FROM public.events_sepolia e
                JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
                JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active
                WHERE e.type = 'created' AND e."to" <> '' AND e."from" <> ''
                ORDER BY e."blockTimestamp" DESC, e."txId"
                LIMIT 21
            ) i
        ), '[]'::json)
    );
$function$;

GRANT EXECUTE ON FUNCTION public.fetch_home() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fetch_home_sepolia() TO anon, authenticated;
