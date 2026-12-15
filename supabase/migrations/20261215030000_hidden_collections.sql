-- Hidden collections: active (their pages, items and wallets work as usual) but unlisted, so only
-- someone who types their slug after the URL finds them. Left out of the collection dropdown (the
-- site, from fetch_collections_with_previews' 'hidden'), the home page (fetch_home: the table,
-- banner strip, Live, Top Sales, Inscriptions, Auctions, Recent Sales, Early Inscriptions and
-- the floor history) and the collection groups (collection_group_items). Their items still show
-- on their owners' wallet pages. First one: Dickscriptions.

ALTER TABLE public.collections ADD COLUMN IF NOT EXISTS hidden boolean NOT NULL DEFAULT false;
ALTER TABLE public.collections_sepolia ADD COLUMN IF NOT EXISTS hidden boolean NOT NULL DEFAULT false;

-- The collections, with 'hidden'; as 20261207030000_collections_rarity_to_site.sql otherwise
CREATE OR REPLACE FUNCTION public.fetch_collections_with_previews(preview_limit integer DEFAULT 25, show_inactive boolean DEFAULT false)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'id', c.id,
        'slug', c.slug,
        'name', c.name,
        'description', c.description,
        'singleName', c."singleName",
        'pluralName', COALESCE(c."pluralName", c."singleName" || 's'),
        'image', c.image,
        'supply', c.supply,
        'active', c.active,
        'mintEnabled', c."mintEnabled",
        'isMinting', c."isMinting",
        'hasBackgrounds', c."hasBackgrounds",
        'hasTransparentImages', c."hasTransparentImages",
        'createdAt', c."createdAt",
        'posterHashId', c."posterHashId",
        'website', c.website,
        'twitter', c.twitter,
        'discord', c.discord,
        'notifications', c.notifications,
        'defaultBackground', c."defaultBackground",
        'standalone', c.standalone,
        'adminAddress', c."adminAddress",
        'ignoredTraitFilters', c."ignoredTraitFilters",
        'ignoredTraitFiltersForCounts', c."ignoredTraitFiltersForCounts",
        'mainTraits', c."mainTraits",
        'attributeOrder', c."attributeOrder",
        'contractAddress', c."contractAddress",
        'type', c."type",
        'attributesUpdatedAt', c."attributesUpdatedAt",
        'rarity', c."rarity",
        'hidden', c.hidden,
        'previews', json_agg(json_build_object(
            'hashId', e."hashId",
            'tokenId', e."tokenId",
            'slug', c.slug,
            'sha', e.sha
        )) FILTER (WHERE e."hashId" IS NOT NULL)
    )
    FROM public.collections c
    LEFT JOIN LATERAL (
        SELECT e."hashId", e."tokenId", e.sha
        FROM public.ethscriptions e
        WHERE e.slug = c.slug
        ORDER BY RANDOM()
        LIMIT preview_limit
    ) e ON true
    WHERE
        (CASE
            WHEN show_inactive = TRUE THEN c.active = FALSE
            ELSE c.active = TRUE
        END)
    GROUP BY c.id, c.slug, c.name, c.image, c.description, c."singleName", c."pluralName", c.supply, c.active,
             c."mintEnabled", c."isMinting", c."hasBackgrounds", c."hasTransparentImages", c."createdAt", c."posterHashId",
             c.website, c.twitter, c.discord, c.notifications, c."defaultBackground", c.standalone,
             c."adminAddress", c."ignoredTraitFilters", c."ignoredTraitFiltersForCounts",
             c."mainTraits", c."attributeOrder", c."contractAddress", c."type";
END;$function$;

CREATE OR REPLACE FUNCTION public.fetch_collections_with_previews_sepolia(preview_limit integer DEFAULT 25, show_inactive boolean DEFAULT false)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'id', c.id,
        'slug', c.slug,
        'name', c.name,
        'description', c.description,
        'singleName', c."singleName",
        'pluralName', COALESCE(c."pluralName", c."singleName" || 's'),
        'image', c.image,
        'supply', c.supply,
        'active', c.active,
        'mintEnabled', c."mintEnabled",
        'isMinting', c."isMinting",
        'hasBackgrounds', c."hasBackgrounds",
        'hasTransparentImages', c."hasTransparentImages",
        'createdAt', c."createdAt",
        'posterHashId', c."posterHashId",
        'website', c.website,
        'twitter', c.twitter,
        'discord', c.discord,
        'notifications', c.notifications,
        'defaultBackground', c."defaultBackground",
        'standalone', c.standalone,
        'adminAddress', c."adminAddress",
        'ignoredTraitFilters', c."ignoredTraitFilters",
        'ignoredTraitFiltersForCounts', c."ignoredTraitFiltersForCounts",
        'mainTraits', c."mainTraits",
        'attributeOrder', c."attributeOrder",
        'contractAddress', c."contractAddress",
        'type', c."type",
        'attributesUpdatedAt', c."attributesUpdatedAt",
        'rarity', c."rarity",
        'hidden', c.hidden,
        'previews', json_agg(json_build_object(
            'hashId', e."hashId",
            'tokenId', e."tokenId",
            'slug', c.slug,
            'sha', e.sha
        )) FILTER (WHERE e."hashId" IS NOT NULL)
    )
    FROM public.collections_sepolia c
    LEFT JOIN LATERAL (
        SELECT e."hashId", e."tokenId", e.sha
        FROM public.ethscriptions_sepolia e
        WHERE e.slug = c.slug
        ORDER BY RANDOM()
        LIMIT preview_limit
    ) e ON true
    WHERE
        (CASE
            WHEN show_inactive = TRUE THEN c.active = FALSE
            ELSE c.active = TRUE
        END)
    GROUP BY c.id, c.slug, c.name, c.image, c.description, c."singleName", c."pluralName", c.supply, c.active,
             c."mintEnabled", c."isMinting", c."hasBackgrounds", c."hasTransparentImages", c."createdAt", c."posterHashId",
             c.website, c.twitter, c.discord, c.notifications, c."defaultBackground", c.standalone,
             c."adminAddress", c."ignoredTraitFilters", c."ignoredTraitFiltersForCounts",
             c."mainTraits", c."attributeOrder", c."contractAddress", c."type";
END;$function$;

-- A group's items: hidden collections' left out
CREATE OR REPLACE FUNCTION public.collection_group_items(p_group text)
 RETURNS TABLE("hashId" text, slug text, block bigint, tx_index bigint, number integer)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT ei."hashId", ei.slug, ei.block, ei.tx_index, ei.number
    FROM public.collection_groups g
    JOIN public.early_items ei ON (ei.block, ei.tx_index) < (g.block, g.tx_index)
    JOIN public.collections c ON c.slug = ei.slug AND c.active AND NOT c.hidden
    WHERE g.slug = p_group;
$function$;

-- fetch_home: hidden collections left out; as 20261215020000_home_floor_history.sql otherwise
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
        WHERE c.active AND NOT c.hidden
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
            WHERE c.active AND NOT c.hidden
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
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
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
                JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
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
