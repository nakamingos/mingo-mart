-- For the collection tables' Last Sale, Owner and Listed columns, and the Oldest Listed sort.
--
-- 1. ethscription_holder: whose an item is. Its depositor when a market holds it in escrow, whoever
--    holds the wrapper when it's in a vault, otherwise its owner.
-- 2. For Sale and Auctions (fetch_ethscriptions_with_listings_and_bids): 'holder', and again
--    'createdAt', 'lastSale', 'lastSoldAt' and 'lastTransferredAt', which 20261214010000 dropped by
--    mistake, so the sorts by them did nothing. Collection groups' get them from it.
-- 3. All (fetch_all_with_pagination, fetch_group_all_with_pagination): 'lastSale' and 'holder', for
--    the page's items only, and the 'oldest-listed' sort.

CREATE OR REPLACE FUNCTION public.ethscription_holder(hash_id text, owner text, prev_owner text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
    SELECT COALESCE(
        (
            SELECT w."wrappedOwner" FROM public.wrapped_ethscriptions w
            WHERE w."hashId" = ethscription_holder.hash_id AND w.active AND w."vaultAddress" = ethscription_holder.owner
            LIMIT 1
        ),
        (
            SELECT ethscription_holder.prev_owner FROM public.escrow_contracts c
            WHERE c.address = ethscription_holder.owner
            LIMIT 1
        ),
        ethscription_holder.owner
    );
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_with_listings_and_bids(collection_slug text DEFAULT 'ethereum-phunks'::text)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$
BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'ethscription', json_strip_nulls(json_build_object(
            'hashId', p."hashId",
            'tokenId', p."tokenId",
            'slug', p."slug",
            'sha', p.sha,
            'owner', p.owner,
            'prevOwner', p."prevOwner",
            'createdAt', p."createdAt"
        )),
        'lastSale', public.ethscription_last_sale(p."hashId"),
        'lastSoldAt', public.ethscription_last_sold_at(p."hashId"),
        'lastTransferredAt', public.ethscription_last_transferred_at(p."hashId"),
        'holder', public.ethscription_holder(p."hashId", p.owner, p."prevOwner"),
        'listing', json_agg(json_strip_nulls(json_build_object(
            'createdAt', l."createdAt",
            'minValue', l."minValue",
            'listedBy', l."listedBy"
        ))) FILTER (WHERE l."hashId" IS NOT NULL),
        'bid', json_agg(json_strip_nulls(json_build_object(
            'createdAt', b."createdAt",
            'value', b.value,
            'fromAddress', b."fromAddress"
        ))) FILTER (WHERE b."hashId" IS NOT NULL),
        'auction', json_agg(json_strip_nulls(json_build_object(
            'auctionId', a."auctionId",
            'createdAt', a."createdAt",
            'prevOwner', a."prevOwner",
            'amount', a.amount,
            'startTime', a."startTime",
            'endTime', a."endTime",
            'bidder', a.bidder,
            'settled', a.settled,
            'duration', a.duration,
            'minBidIncrementPercentage', a."minBidIncrementPercentage",
            'timeBuffer', a."timeBuffer",
            'reservePrice', a."reservePrice"
        ))) FILTER (WHERE a."hashId" IS NOT NULL),
        'externalListing', COALESCE(
            (
                SELECT json_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt"
                )
                FROM public.listings x
                JOIN public.escrow_contracts c ON c.address = p.owner AND c.venue = x.venue
                WHERE x."hashId" = p."hashId"
                  AND x."listedBy" = p."prevOwner"
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND x.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
                LIMIT 1
            ),
            -- On OpenSea: a wrapped item still in its vault, listed by whoever holds the wrapper.
            -- bundleSize: how many items it sells together.
            (
                SELECT json_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', public.wrapped_bundle_size(w."wrapperContract", w."wrapperTokenId")
                )
                FROM public.listings x
                JOIN public.wrapped_ethscriptions w
                  ON w."hashId" = x."hashId" AND w.active AND w."vaultAddress" = p.owner AND w."wrappedOwner" = x."listedBy"
                WHERE x."hashId" = p."hashId"
                  AND x.venue = 'opensea'
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                LIMIT 1
            )
        )
    )
    FROM public.ethscriptions p
    LEFT JOIN public.listings l ON p."hashId" = l."hashId" AND l."toAddress" = '0x0000000000000000000000000000000000000000' AND l.venue = 'mingomart-market'
    LEFT JOIN public.bids b ON p."hashId" = b."hashId"
    LEFT JOIN public.auctions a ON p."hashId" = a."hashId" AND a."settled" = false
    WHERE
        p."slug" = collection_slug
        AND (EXISTS (SELECT 1 FROM public.listings l2 WHERE l2."hashId" = p."hashId" AND l2."toAddress" = '0x0000000000000000000000000000000000000000' AND l2.venue = 'mingomart-market')
             OR EXISTS (SELECT 1 FROM public.bids b2 WHERE b2."hashId" = p."hashId")
             OR EXISTS (SELECT 1 FROM public.auctions a2 WHERE a2."hashId" = p."hashId" AND a2."settled" = false)
             OR EXISTS (
                SELECT 1 FROM public.listings x2
                JOIN public.escrow_contracts c2 ON c2.address = p.owner AND c2.venue = x2.venue
                WHERE x2."hashId" = p."hashId"
                  AND x2."listedBy" = p."prevOwner"
                  AND x2."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND x2.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
             )
             -- Listed on OpenSea (a handful at most: worked out once, not per item)
             OR p."hashId" IN (
                SELECT x3."hashId"
                FROM public.listings x3
                JOIN public.wrapped_ethscriptions w3
                  ON w3."hashId" = x3."hashId" AND w3.active AND w3."wrappedOwner" = x3."listedBy"
                JOIN public.ethscriptions e3 ON e3."hashId" = x3."hashId" AND e3.owner = w3."vaultAddress"
                WHERE x3.venue = 'opensea'
                  AND x3."toAddress" = '0x0000000000000000000000000000000000000000'
             ))
    GROUP BY p."hashId";
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_with_listings_and_bids_sepolia(collection_slug text DEFAULT 'ethereum-phunks'::text)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$
BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'ethscription', json_strip_nulls(json_build_object(
            'hashId', p."hashId",
            'tokenId', p."tokenId",
            'slug', p."slug",
            'sha', p.sha,
            'owner', p.owner,
            'prevOwner', p."prevOwner",
            'createdAt', p."createdAt"
        )),
        'lastSale', public.ethscription_last_sale_sepolia(p."hashId"),
        'lastSoldAt', public.ethscription_last_sold_at_sepolia(p."hashId"),
        'lastTransferredAt', public.ethscription_last_transferred_at_sepolia(p."hashId"),
        'listing', json_agg(json_strip_nulls(json_build_object(
            'createdAt', l."createdAt",
            'minValue', l."minValue",
            'listedBy', l."listedBy"
        ))) FILTER (WHERE l."hashId" IS NOT NULL),
        'bid', json_agg(json_strip_nulls(json_build_object(
            'createdAt', b."createdAt",
            'value', b.value,
            'fromAddress', b."fromAddress"
        ))) FILTER (WHERE b."hashId" IS NOT NULL),
        'auction', json_agg(json_strip_nulls(json_build_object(
            'auctionId', a."auctionId",
            'createdAt', a."createdAt",
            'prevOwner', a."prevOwner",
            'amount', a.amount,
            'startTime', a."startTime",
            'endTime', a."endTime",
            'bidder', a.bidder,
            'settled', a.settled,
            'duration', a.duration,
            'minBidIncrementPercentage', a."minBidIncrementPercentage",
            'timeBuffer', a."timeBuffer",
            'reservePrice', a."reservePrice"
        ))) FILTER (WHERE a."hashId" IS NOT NULL),
        'externalListing', COALESCE(
            (
                SELECT json_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt"
                )
                FROM public.listings_sepolia x
                JOIN public.escrow_contracts_sepolia c ON c.address = p.owner AND c.venue = x.venue
                WHERE x."hashId" = p."hashId"
                  AND x."listedBy" = p."prevOwner"
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND x.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
                LIMIT 1
            ),
            -- On OpenSea: a wrapped item still in its vault, listed by whoever holds the wrapper.
            -- bundleSize: how many items it sells together.
            (
                SELECT json_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', public.wrapped_bundle_size_sepolia(w."wrapperContract", w."wrapperTokenId")
                )
                FROM public.listings_sepolia x
                JOIN public.wrapped_ethscriptions_sepolia w
                  ON w."hashId" = x."hashId" AND w.active AND w."vaultAddress" = p.owner AND w."wrappedOwner" = x."listedBy"
                WHERE x."hashId" = p."hashId"
                  AND x.venue = 'opensea'
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                LIMIT 1
            )
        )
    )
    FROM public.ethscriptions_sepolia p
    LEFT JOIN public.listings_sepolia l ON p."hashId" = l."hashId" AND l."toAddress" = '0x0000000000000000000000000000000000000000' AND l.venue = 'mingomart-market'
    LEFT JOIN public.bids_sepolia b ON p."hashId" = b."hashId"
    LEFT JOIN public.auctions_sepolia a ON p."hashId" = a."hashId" AND a."settled" = false
    WHERE
        p."slug" = collection_slug
        AND (EXISTS (SELECT 1 FROM public.listings_sepolia l2 WHERE l2."hashId" = p."hashId" AND l2."toAddress" = '0x0000000000000000000000000000000000000000' AND l2.venue = 'mingomart-market')
             OR EXISTS (SELECT 1 FROM public.bids_sepolia b2 WHERE b2."hashId" = p."hashId")
             OR EXISTS (SELECT 1 FROM public.auctions_sepolia a2 WHERE a2."hashId" = p."hashId" AND a2."settled" = false)
             OR EXISTS (
                SELECT 1 FROM public.listings_sepolia x2
                JOIN public.escrow_contracts_sepolia c2 ON c2.address = p.owner AND c2.venue = x2.venue
                WHERE x2."hashId" = p."hashId"
                  AND x2."listedBy" = p."prevOwner"
                  AND x2."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND x2.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
             )
             -- Listed on OpenSea (a handful at most: worked out once, not per item)
             OR p."hashId" IN (
                SELECT x3."hashId"
                FROM public.listings_sepolia x3
                JOIN public.wrapped_ethscriptions_sepolia w3
                  ON w3."hashId" = x3."hashId" AND w3.active AND w3."wrappedOwner" = x3."listedBy"
                JOIN public.ethscriptions_sepolia e3 ON e3."hashId" = x3."hashId" AND e3.owner = w3."vaultAddress"
                WHERE x3.venue = 'opensea'
                  AND x3."toAddress" = '0x0000000000000000000000000000000000000000'
             ))
    GROUP BY p."hashId";
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_all_with_pagination(p_slug text, p_from_num integer, p_to_num integer, p_filters jsonb, p_sort_by text DEFAULT 'id'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
    result_json JSONB;
    total_count INTEGER;
    filter_count INTEGER;
    trait_count_filter TEXT;
    has_trait_count_filter BOOLEAN;
    collection_trait_exclusions TEXT[];
BEGIN
    SELECT ARRAY(
        SELECT jsonb_array_elements_text(c."ignoredTraitFiltersForCounts")
    )
    INTO collection_trait_exclusions
    FROM collections c
    WHERE c.slug = p_slug;

    SELECT p_filters ->> 'trait_count' INTO trait_count_filter;
    has_trait_count_filter := trait_count_filter IS NOT NULL;

    SELECT COUNT(*)
    INTO filter_count
    FROM jsonb_each(COALESCE(p_filters, '{}'::jsonb))
    WHERE key != 'trait_count';

    SELECT COUNT(*)
    INTO total_count
    FROM ethscriptions e
    LEFT JOIN attributes a ON e.sha = a.sha
    WHERE e.slug = p_slug
    AND (filter_count = 0 OR public.attributes_match_trait_filters(a.values, p_filters))
    AND (
        NOT has_trait_count_filter OR
        CASE
            WHEN trait_count_filter LIKE '%-%' AND trait_count_filter ~ '^[0-9]+-[0-9]+$' THEN
                (
                    SELECT COALESCE(SUM(
                        CASE
                            WHEN jsonb_typeof(a.values -> k) = 'array'
                            THEN jsonb_array_length(a.values -> k)
                            ELSE 1
                        END
                    ), 0)
                    FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                    WHERE k <> ALL(collection_trait_exclusions)
                ) BETWEEN
                    split_part(trait_count_filter, '-', 1)::INTEGER AND
                    split_part(trait_count_filter, '-', 2)::INTEGER
            ELSE
                (
                    SELECT COALESCE(SUM(
                        CASE
                            WHEN jsonb_typeof(a.values -> k) = 'array'
                            THEN jsonb_array_length(a.values -> k)
                            ELSE 1
                        END
                    ), 0)
                    FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                    WHERE k <> ALL(collection_trait_exclusions)
                ) = trait_count_filter::INTEGER
        END
    );

    SELECT
        jsonb_build_object(
            'data', COALESCE(jsonb_agg(t.*), '[]'::jsonb),
            'total_count', total_count
        )
    INTO result_json
    FROM (
        SELECT
            e."tokenId",
            e.slug,
            e."hashId",
            e.sha,
            public.ethscription_last_sale(e."hashId") as "lastSale",
            public.ethscription_holder(e."hashId", e.owner, e."prevOwner") as holder,
            CASE
                WHEN l."hashId" IS NOT NULL THEN
                    jsonb_build_object(
                        'listed', l.listed,
                        'toAddress', l."toAddress",
                        'minValue', l."minValue",
                        'listedBy', l."listedBy",
                        'txHash', l."txHash",
                        'l2', l.l2,
                        'createdAt', l."createdAt"
                    )
                ELSE NULL
            END as listing,
            (
                SELECT jsonb_build_object(
            'auctionId', au."auctionId",
            'prevOwner', au."prevOwner",
            'amount', au.amount,
            'startTime', au."startTime",
            'endTime', au."endTime",
            'bidder', au.bidder,
            'settled', au.settled,
            'duration', au.duration,
            'minBidIncrementPercentage', au."minBidIncrementPercentage",
            'timeBuffer', au."timeBuffer",
            'reservePrice', au."reservePrice"
        )
                FROM public.auctions au
                WHERE au."hashId" = e."hashId" AND au."prevOwner" = e."prevOwner" AND au.settled = false
                ORDER BY au."auctionId" DESC
                LIMIT 1
            ) as auction,
            -- The item's price at another market: the one holding it in escrow for prevOwner, or
            -- OpenSea for a wrapped item still in its vault, listed by whoever holds the wrapper.
            -- bundleSize: how many items that OpenSea listing sells together (a vault can hold several).
            (
                SELECT jsonb_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', CASE WHEN x.venue = 'opensea'
                        THEN public.wrapped_bundle_size(wx."wrapperContract", wx."wrapperTokenId") END
                )
                FROM public.listings x
                LEFT JOIN LATERAL (
                    SELECT w."wrapperContract", w."wrapperTokenId", w."wrappedOwner"
                    FROM public.wrapped_ethscriptions w
                    WHERE w."hashId" = e."hashId" AND w.active AND w."vaultAddress" = e.owner
                    LIMIT 1
                ) wx ON true
                WHERE x."hashId" = e."hashId"
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND (
                    (
                        x."listedBy" = e."prevOwner"
                        AND x.venue = (
                            SELECT c.venue FROM public.escrow_contracts c
                            WHERE c.address = e.owner AND c.venue NOT IN ('mingomart-market', 'mingomart-auction')
                        )
                    )
                    OR (x.venue = 'opensea' AND x."listedBy" = wx."wrappedOwner")
                  )
                LIMIT 1
            ) as "externalListing"
        FROM ethscriptions e
        LEFT JOIN attributes a ON e.sha = a.sha
        LEFT JOIN listings l ON e."hashId" = l."hashId" AND l.venue = 'mingomart-market'
        -- For the sorts that need them (looked up only for those). Other markets' prices, for the
        -- price sorts and Recently Listed: the externalListing above, but for every item, so found
        -- from the (few) listings rather than per item: per item, a page read most of the database.
        LEFT JOIN (
            SELECT DISTINCT ON (x."hashId") x."hashId", x."minValue", x."createdAt"
            FROM public.listings x
            JOIN public.ethscriptions e2 ON e2."hashId" = x."hashId" AND e2.slug = p_slug
            LEFT JOIN public.escrow_contracts c2
              ON c2.address = e2.owner AND c2.venue NOT IN ('mingomart-market', 'mingomart-auction')
            LEFT JOIN public.wrapped_ethscriptions w2
              ON w2."hashId" = e2."hashId" AND w2.active AND w2."vaultAddress" = e2.owner
            WHERE p_sort_by IN ('price-low', 'price-high', 'recently-listed', 'oldest-listed')
              AND x."toAddress" = '0x0000000000000000000000000000000000000000'
              AND (
                (x."listedBy" = e2."prevOwner" AND x.venue = c2.venue)
                OR (x.venue = 'opensea' AND x."listedBy" = w2."wrappedOwner")
              )
            ORDER BY x."hashId"
        ) xp ON xp."hashId" = e."hashId"
        -- The last sale, the last time it changed hands
        LEFT JOIN LATERAL (
            SELECT ev.value::numeric AS value, ev."blockTimestamp" AS at
            FROM public.events ev
            WHERE p_sort_by IN ('last-sale-high', 'last-sale-low', 'recently-sold')
              AND ev.type = 'HashBought' AND ev."hashId" = e."hashId"
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) sale ON true
        LEFT JOIN LATERAL (
            SELECT ev."blockTimestamp" AS at
            FROM public.events ev
            WHERE p_sort_by = 'recently-transferred'
              AND ev."hashId" = e."hashId" AND ev.type IN ('transfer', 'HashBought')
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) moved ON true
        WHERE e.slug = p_slug
        AND (filter_count = 0 OR public.attributes_match_trait_filters(a.values, p_filters))
        AND (
            NOT has_trait_count_filter OR
            CASE
                WHEN trait_count_filter LIKE '%-%' AND trait_count_filter ~ '^[0-9]+-[0-9]+$' THEN
                    (
                        SELECT COALESCE(SUM(
                            CASE
                                WHEN jsonb_typeof(a.values -> k) = 'array'
                                THEN jsonb_array_length(a.values -> k)
                                ELSE 1
                            END
                        ), 0)
                        FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                        WHERE k <> ALL(collection_trait_exclusions)
                    ) BETWEEN
                        split_part(trait_count_filter, '-', 1)::INTEGER AND
                        split_part(trait_count_filter, '-', 2)::INTEGER
                ELSE
                    (
                        SELECT COALESCE(SUM(
                            CASE
                                WHEN jsonb_typeof(a.values -> k) = 'array'
                                THEN jsonb_array_length(a.values -> k)
                                ELSE 1
                            END
                        ), 0)
                        FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                        WHERE k <> ALL(collection_trait_exclusions)
                    ) = trait_count_filter::INTEGER
            END
        )
        -- Missing values (unlisted, never sold) last; ties by token ID
        ORDER BY
            CASE
                WHEN p_sort_by = 'price-low' THEN NULLIF(COALESCE(l."minValue", xp."minValue")::numeric, 0)
                WHEN p_sort_by = 'price-high' THEN -NULLIF(COALESCE(l."minValue", xp."minValue")::numeric, 0)
                WHEN p_sort_by = 'rank-low' THEN -COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), 999999)
                WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", xp."createdAt"))
                WHEN p_sort_by = 'oldest-listed' THEN EXTRACT(EPOCH FROM COALESCE(l."createdAt", xp."createdAt"))
                WHEN p_sort_by = 'recently-created' THEN -EXTRACT(EPOCH FROM e."createdAt")
                WHEN p_sort_by = 'oldest' THEN EXTRACT(EPOCH FROM e."createdAt")
                WHEN p_sort_by = 'last-sale-high' THEN -NULLIF(sale.value, 0)
                WHEN p_sort_by = 'last-sale-low' THEN NULLIF(sale.value, 0)
                WHEN p_sort_by = 'recently-sold' THEN -EXTRACT(EPOCH FROM sale.at)
                WHEN p_sort_by = 'recently-transferred' THEN -EXTRACT(EPOCH FROM moved.at)
                ELSE e."tokenId"::numeric
            END NULLS LAST,
            e."tokenId"
        LIMIT p_to_num - p_from_num + 1
        OFFSET p_from_num
    ) t;

    RETURN result_json;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_group_all_with_pagination(p_group text, p_from_num integer, p_to_num integer, p_filters jsonb DEFAULT NULL::jsonb, p_sort_by text DEFAULT 'id'::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
    WITH items AS MATERIALIZED (
        SELECT gi."hashId", public.early_position(gi.block, gi.tx_index) AS position, gi.number
        FROM public.collection_group_items(p_group) gi
    ),
    page AS (
        SELECT
            e."tokenId",
            e.slug,
            e."hashId",
            e.sha,
            e.owner,
            e."prevOwner",
            i.position,
            i.number AS "ethscriptionNumber",
            CASE
                WHEN l."hashId" IS NOT NULL THEN
                    jsonb_build_object(
                        'listed', l.listed,
                        'toAddress', l."toAddress",
                        'minValue', l."minValue",
                        'listedBy', l."listedBy",
                        'txHash', l."txHash",
                        'l2', l.l2,
                        'createdAt', l."createdAt"
                    )
                ELSE NULL
            END AS listing,
            (
                SELECT jsonb_build_object(
                    'auctionId', au."auctionId",
                    'prevOwner', au."prevOwner",
                    'amount', au.amount,
                    'startTime', au."startTime",
                    'endTime', au."endTime",
                    'bidder', au.bidder,
                    'settled', au.settled,
                    'duration', au.duration,
                    'minBidIncrementPercentage', au."minBidIncrementPercentage",
                    'timeBuffer', au."timeBuffer",
                    'reservePrice', au."reservePrice"
                )
                FROM public.auctions au
                WHERE au."hashId" = e."hashId" AND au."prevOwner" = e."prevOwner" AND au.settled = false
                ORDER BY au."auctionId" DESC
                LIMIT 1
            ) AS auction,
            xl.listing AS "externalListing",
            ROW_NUMBER() OVER (ORDER BY
                CASE
                    WHEN p_sort_by = 'price-low' THEN NULLIF(COALESCE(l."minValue", xl.listing ->> 'minValue')::numeric, 0)
                    WHEN p_sort_by = 'price-high' THEN -NULLIF(COALESCE(l."minValue", xl.listing ->> 'minValue')::numeric, 0)
                    WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", (xl.listing ->> 'createdAt')::timestamptz))
                    WHEN p_sort_by = 'oldest-listed' THEN EXTRACT(EPOCH FROM COALESCE(l."createdAt", (xl.listing ->> 'createdAt')::timestamptz))
                    WHEN p_sort_by = 'recently-created' THEN -i.position
                    WHEN p_sort_by = 'oldest' THEN i.position
                    WHEN p_sort_by = 'last-sale-high' THEN -NULLIF(sale.value, 0)
                    WHEN p_sort_by = 'last-sale-low' THEN NULLIF(sale.value, 0)
                    WHEN p_sort_by = 'recently-sold' THEN -EXTRACT(EPOCH FROM sale.at)
                    WHEN p_sort_by = 'recently-transferred' THEN -EXTRACT(EPOCH FROM moved.at)
                    ELSE i.position
                END NULLS LAST,
                i.position
            ) AS n
        FROM items i
        JOIN public.ethscriptions e ON e."hashId" = i."hashId"
        LEFT JOIN public.listings l ON e."hashId" = l."hashId" AND l.venue = 'mingomart-market'
        -- The item's price at another market: the one holding it in escrow for prevOwner, or
        -- OpenSea for a wrapped item still in its vault, listed by whoever holds the wrapper
        LEFT JOIN LATERAL (
                SELECT jsonb_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', CASE WHEN x.venue = 'opensea'
                        THEN public.wrapped_bundle_size(wx."wrapperContract", wx."wrapperTokenId") END
                ) AS listing
                FROM public.listings x
                LEFT JOIN LATERAL (
                    SELECT w."wrapperContract", w."wrapperTokenId", w."wrappedOwner"
                    FROM public.wrapped_ethscriptions w
                    WHERE w."hashId" = e."hashId" AND w.active AND w."vaultAddress" = e.owner
                    LIMIT 1
                ) wx ON true
                WHERE x."hashId" = e."hashId"
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND (
                    (
                        x."listedBy" = e."prevOwner"
                        AND x.venue = (
                            SELECT c.venue FROM public.escrow_contracts c
                            WHERE c.address = e.owner AND c.venue NOT IN ('mingomart-market', 'mingomart-auction')
                        )
                    )
                    OR (x.venue = 'opensea' AND x."listedBy" = wx."wrappedOwner")
                  )
                LIMIT 1
        ) xl ON true
        -- For the sorts that need them (looked up only for those): the last sale, the last time it
        -- changed hands
        LEFT JOIN LATERAL (
            SELECT ev.value::numeric AS value, ev."blockTimestamp" AS at
            FROM public.events ev
            WHERE p_sort_by IN ('last-sale-high', 'last-sale-low', 'recently-sold')
              AND ev.type = 'HashBought' AND ev."hashId" = e."hashId"
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) sale ON true
        LEFT JOIN LATERAL (
            SELECT ev."blockTimestamp" AS at
            FROM public.events ev
            WHERE p_sort_by = 'recently-transferred'
              AND ev."hashId" = e."hashId" AND ev.type IN ('transfer', 'HashBought')
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) moved ON true
    )
    SELECT jsonb_build_object(
        'data', COALESCE((
            SELECT jsonb_agg(
                (to_jsonb(p) - 'n') || jsonb_build_object(
                    'lastSale', public.ethscription_last_sale(p."hashId"),
                    'holder', public.ethscription_holder(p."hashId", p.owner, p."prevOwner")
                )
                ORDER BY p.n
            )
            FROM page p
            WHERE p.n > p_from_num AND p.n <= p_to_num + 1
        ), '[]'::jsonb),
        'total_count', (SELECT COUNT(*) FROM items)
    );
$function$;
