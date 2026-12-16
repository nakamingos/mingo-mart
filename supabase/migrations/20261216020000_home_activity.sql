-- The home page's Live tab can show more than sales: a filter beside the range buttons picks
-- Sold, Offered, Transferred and Auction (none picked: all of them). fetch_home_activity(_sepolia)
-- returns the latest 50 of those across the collections, like fetch_home's recentSales.

CREATE OR REPLACE FUNCTION public.fetch_home_activity(p_kinds text DEFAULT NULL::text, p_limit integer DEFAULT 50)
 RETURNS json
 LANGUAGE sql
 STABLE
AS $function$
    -- The home page's Live tab: the latest activity across the collections (not hidden ones), of
    -- the kinds picked (a comma-separated list; none is all of them):
    --   sold      sales (and transfers paid for without a sale event), auction wins included
    --   offered   listings
    --   transfer  items given to someone: not a sale's own transfer, and not into or out of a
    --             market's or the auction house's escrow, or an Emblem vault
    --   auction   auctions started, bids, and auctions won or ended without bids
    -- Values in ETH. Each kind reads its newest events first (events_type_recent_idx).
    WITH kinds AS (
        SELECT COALESCE(string_to_array(NULLIF(p_kinds, ''), ','), ARRAY['sold', 'offered', 'transfer', 'auction']) AS k
    ),
    picked AS (
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events e
            JOIN public.ethscriptions es ON es."hashId" = e."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'HashBought' AND e."to" <> '' AND e."from" <> ''
              AND (
                  EXISTS (SELECT 1 FROM kinds WHERE 'sold' = ANY (k))
                  OR (EXISTS (SELECT 1 FROM kinds WHERE 'auction' = ANY (k)) AND e.venue = 'mingomart-auction')
              )
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events e
            JOIN public.ethscriptions es ON es."hashId" = e."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'transfer' AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'sold' = ANY (k))
              AND COALESCE(NULLIF(e.value, ''), '0')::numeric <> 0
              -- No older than the p_limit-th newest sale: older ones wouldn't make the list
              AND e."blockTimestamp" >= COALESCE((
                  SELECT b."blockTimestamp"
                  FROM public.events b
                  JOIN public.ethscriptions bs ON bs."hashId" = b."hashId"
                  JOIN public.collections bc ON bc.slug = bs.slug AND bc.active AND NOT bc.hidden
                  WHERE b.type = 'HashBought' AND b."to" <> '' AND b."from" <> ''
                  ORDER BY b."blockTimestamp" DESC
                  OFFSET p_limit - 1 LIMIT 1
              ), '-infinity'::timestamp with time zone)
              AND NOT EXISTS (
                  SELECT 1 FROM public.events s
                  WHERE s.type = 'HashBought' AND s."hashId" = e."hashId" AND s."txHash" = e."txHash"
              )
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events e
            JOIN public.ethscriptions es ON es."hashId" = e."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'transfer' AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'transfer' = ANY (k))
              AND COALESCE(NULLIF(e.value, ''), '0')::numeric = 0
              AND NOT EXISTS (
                  SELECT 1 FROM public.events s
                  WHERE s.type = 'HashBought' AND s."hashId" = e."hashId" AND s."txHash" = e."txHash"
              )
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts x WHERE x.address IN (e."to", e."from"))
              AND e.venue IS DISTINCT FROM 'emblem-vault'
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events e
            JOIN public.ethscriptions es ON es."hashId" = e."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'HashOffered' AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'offered' = ANY (k))
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events e
            JOIN public.ethscriptions es ON es."hashId" = e."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type IN ('AuctionCreated', 'AuctionBid', 'AuctionSettled') AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'auction' = ANY (k))
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
    )
    SELECT COALESCE(json_agg(json_build_object(
        'hashId', p."hashId", 'tokenId', p."tokenId", 'sha', p.sha, 'slug', p.slug,
        'value', COALESCE(NULLIF(p.value, ''), '0')::numeric / 1e18,
        'blockTimestamp', p."blockTimestamp", 'txHash', p."txHash",
        'from', p."from", 'to', p."to", 'type', p.type, 'venue', p.venue
    ) ORDER BY p."blockTimestamp" DESC, p."txIndex" DESC, p."hashId", (p.type = 'HashBought'), p."txId"), '[]'::json)
    FROM (
        SELECT * FROM picked
        ORDER BY "blockTimestamp" DESC, "txIndex" DESC, "hashId", (type = 'HashBought'), "txId"
        LIMIT p_limit
    ) p;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_home_activity_sepolia(p_kinds text DEFAULT NULL::text, p_limit integer DEFAULT 50)
 RETURNS json
 LANGUAGE sql
 STABLE
AS $function$
    -- The home page's Live tab: the latest activity across the collections (not hidden ones), of
    -- the kinds picked (a comma-separated list; none is all of them):
    --   sold      sales (and transfers paid for without a sale event), auction wins included
    --   offered   listings
    --   transfer  items given to someone: not a sale's own transfer, and not into or out of a
    --             market's or the auction house's escrow, or an Emblem vault
    --   auction   auctions started, bids, and auctions won or ended without bids
    WITH kinds AS (
        SELECT COALESCE(string_to_array(NULLIF(p_kinds, ''), ','), ARRAY['sold', 'offered', 'transfer', 'auction']) AS k
    ),
    picked AS (
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events_sepolia e
            JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'HashBought' AND e."to" <> '' AND e."from" <> ''
              AND (
                  EXISTS (SELECT 1 FROM kinds WHERE 'sold' = ANY (k))
                  OR (EXISTS (SELECT 1 FROM kinds WHERE 'auction' = ANY (k)) AND e.venue = 'mingomart-auction')
              )
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events_sepolia e
            JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'transfer' AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'sold' = ANY (k))
              AND COALESCE(NULLIF(e.value, ''), '0')::numeric <> 0
              -- No older than the p_limit-th newest sale: older ones wouldn't make the list
              AND e."blockTimestamp" >= COALESCE((
                  SELECT b."blockTimestamp"
                  FROM public.events_sepolia b
                  JOIN public.ethscriptions_sepolia bs ON bs."hashId" = b."hashId"
                  JOIN public.collections_sepolia bc ON bc.slug = bs.slug AND bc.active AND NOT bc.hidden
                  WHERE b.type = 'HashBought' AND b."to" <> '' AND b."from" <> ''
                  ORDER BY b."blockTimestamp" DESC
                  OFFSET p_limit - 1 LIMIT 1
              ), '-infinity'::timestamp with time zone)
              AND NOT EXISTS (
                  SELECT 1 FROM public.events_sepolia s
                  WHERE s.type = 'HashBought' AND s."hashId" = e."hashId" AND s."txHash" = e."txHash"
              )
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events_sepolia e
            JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'transfer' AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'transfer' = ANY (k))
              AND COALESCE(NULLIF(e.value, ''), '0')::numeric = 0
              AND NOT EXISTS (
                  SELECT 1 FROM public.events_sepolia s
                  WHERE s.type = 'HashBought' AND s."hashId" = e."hashId" AND s."txHash" = e."txHash"
              )
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts_sepolia x WHERE x.address IN (e."to", e."from"))
              AND e.venue IS DISTINCT FROM 'emblem-vault'
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events_sepolia e
            JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type = 'HashOffered' AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'offered' = ANY (k))
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug
            FROM public.events_sepolia e
            JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active AND NOT c.hidden
            WHERE e.type IN ('AuctionCreated', 'AuctionBid', 'AuctionSettled') AND e."to" <> '' AND e."from" <> ''
              AND EXISTS (SELECT 1 FROM kinds WHERE 'auction' = ANY (k))
            ORDER BY e."blockTimestamp" DESC
            LIMIT p_limit
        )
    )
    SELECT COALESCE(json_agg(json_build_object(
        'hashId', p."hashId", 'tokenId', p."tokenId", 'sha', p.sha, 'slug', p.slug,
        'value', COALESCE(NULLIF(p.value, ''), '0')::numeric / 1e18,
        'blockTimestamp', p."blockTimestamp", 'txHash', p."txHash",
        'from', p."from", 'to', p."to", 'type', p.type, 'venue', p.venue
    ) ORDER BY p."blockTimestamp" DESC, p."txIndex" DESC, p."hashId", (p.type = 'HashBought'), p."txId"), '[]'::json)
    FROM (
        SELECT * FROM picked
        ORDER BY "blockTimestamp" DESC, "txIndex" DESC, "hashId", (type = 'HashBought'), "txId"
        LIMIT p_limit
    ) p;
$function$;

GRANT EXECUTE ON FUNCTION public.fetch_home_activity(text, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fetch_home_activity_sepolia(text, integer) TO anon, authenticated;
