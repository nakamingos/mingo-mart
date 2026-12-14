-- The for-sale grid also shows OpenSea listings of Emblem-wrapped items (items still in their
-- vault, listed by whoever holds the wrapper), as the All grid already did, with bundleSize, since a
-- vault can hold several items sold together. Mingo Mart can't buy them (yet), unlike
-- BUYABLE_VENUES: the item page sends buyers to OpenSea.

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
            'prevOwner', p."prevOwner"
        )),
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
            'prevOwner', p."prevOwner"
        )),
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

