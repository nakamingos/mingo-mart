-- Wallet activity on the Owned pages: everything a wallet did, or had done to it, newest first.
--
-- Two small indexes find a wallet's events by each side of them. They leave out the zero address (a
-- third of all "to"s), and an event from a wallet to itself is only in the second, so no event is
-- found twice. The function's WHERE clauses repeat their conditions, or they can't be used.

CREATE INDEX IF NOT EXISTS events_from_recent_idx ON public.events ("from", "blockTimestamp" DESC)
    WHERE "from" <> '0x0000000000000000000000000000000000000000' AND "from" <> '' AND "from" <> "to";
CREATE INDEX IF NOT EXISTS events_to_recent_idx ON public.events ("to", "blockTimestamp" DESC)
    WHERE "to" <> '0x0000000000000000000000000000000000000000' AND "to" <> '';

CREATE INDEX IF NOT EXISTS events_sepolia_from_recent_idx ON public.events_sepolia ("from", "blockTimestamp" DESC)
    WHERE "from" <> '0x0000000000000000000000000000000000000000' AND "from" <> '' AND "from" <> "to";
CREATE INDEX IF NOT EXISTS events_sepolia_to_recent_idx ON public.events_sepolia ("to", "blockTimestamp" DESC)
    WHERE "to" <> '0x0000000000000000000000000000000000000000' AND "to" <> '';

-- fetch_wallet_activity(_sepolia): a page of a wallet's events in the active collections (not hidden
-- ones), in one collection (p_slug), or in a collection group's items (p_group). In the order of the
-- other activity lists: within a transaction item by item, a sale's transfer before the sale.
--
-- kind is the event from the wallet's side, and what p_kinds (a comma-separated list; none is all of
-- them) picks from: bought, sold, offered, offer-withdrawn, auction (also auctions won and sold),
-- created, wrapped, unwrapped, sent, received, escrow (into a market's escrow) and withdrawn (back out
-- of it unsold). wrapTokens: the vaults holding the item at the time, to show a bundle as one row.

CREATE OR REPLACE FUNCTION public.fetch_wallet_activity(
    p_wallet text,
    p_kinds text DEFAULT NULL::text,
    p_slug text DEFAULT NULL::text,
    p_group text DEFAULT NULL::text,
    p_limit integer DEFAULT 100,
    p_offset integer DEFAULT 0
)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockNumber" bigint, "blockTimestamp" timestamp with time zone, type text, kind text, value text, venue text, slug text, sha text, "txHash" text, "txId" text, "ethscriptionNumber" integer, "wrapTokens" text[])
 LANGUAGE sql
 STABLE
AS $function$
    WITH mine AS (
        (
            SELECT e.*, es."tokenId", es.sha, es.slug, k.kind, gi.number AS number
            FROM public.events e
            JOIN public.ethscriptions es ON es."hashId" = e."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
            LEFT JOIN public.collection_group_items(p_group) gi ON p_group IS NOT NULL AND gi."hashId" = e."hashId"
            CROSS JOIN LATERAL (
                SELECT CASE
                    WHEN e.type = 'HashBought' THEN CASE WHEN e."to" = p_wallet THEN 'bought' ELSE 'sold' END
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
                    WHEN e."to" = p_wallet THEN 'received'
                    ELSE 'sent'
                END AS kind
            ) k
            WHERE e."from" = p_wallet AND e."from" <> '0x0000000000000000000000000000000000000000' AND e."from" <> '' AND e."from" <> e."to"
              AND (p_slug IS NULL OR es.slug = p_slug)
              AND (p_group IS NULL OR gi."hashId" IS NOT NULL)
              AND (
                  NULLIF(p_kinds, '') IS NULL
                  OR k.kind = ANY (string_to_array(p_kinds, ','))
                  -- An auction won or sold is both
                  OR (e.venue = 'mingomart-auction' AND e.type = 'HashBought' AND 'auction' = ANY (string_to_array(p_kinds, ',')))
              )
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT p_offset + p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug, k.kind, gi.number AS number
            FROM public.events e
            JOIN public.ethscriptions es ON es."hashId" = e."hashId"
            JOIN public.collections c ON c.slug = es.slug AND c.active AND NOT c.hidden
            LEFT JOIN public.collection_group_items(p_group) gi ON p_group IS NOT NULL AND gi."hashId" = e."hashId"
            CROSS JOIN LATERAL (
                SELECT CASE
                    WHEN e.type = 'HashBought' THEN CASE WHEN e."to" = p_wallet THEN 'bought' ELSE 'sold' END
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
                    WHEN e."to" = p_wallet THEN 'received'
                    ELSE 'sent'
                END AS kind
            ) k
            WHERE e."to" = p_wallet AND e."to" <> '0x0000000000000000000000000000000000000000' AND e."to" <> ''
              AND (p_slug IS NULL OR es.slug = p_slug)
              AND (p_group IS NULL OR gi."hashId" IS NOT NULL)
              AND (
                  NULLIF(p_kinds, '') IS NULL
                  OR k.kind = ANY (string_to_array(p_kinds, ','))
                  -- An auction won or sold is both
                  OR (e.venue = 'mingomart-auction' AND e.type = 'HashBought' AND 'auction' = ANY (string_to_array(p_kinds, ',')))
              )
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT p_offset + p_limit
        )
    ),
    page AS (
        SELECT m.*
        FROM mine m
        ORDER BY m."blockTimestamp" DESC, m."txIndex" DESC, m."hashId", (m.type = 'HashBought') ASC, m."txId" ASC
        LIMIT p_limit OFFSET p_offset
    )
    SELECT p."hashId", p."from", p."to", p."tokenId", p."blockNumber", p."blockTimestamp", p.type, p.kind, p.value, p.venue,
        p.slug, p.sha, p."txHash", p."txId", p.number,
        (
            SELECT array_agg(w."wrapperContract" || ':' || w."wrapperTokenId")
            FROM public.wrapped_ethscriptions w
            WHERE w."hashId" = p."hashId"
              AND (p."blockNumber" IS NULL OR w."wrappedAtBlock" IS NULL OR w."wrappedAtBlock" <= p."blockNumber")
              AND (p."blockNumber" IS NULL OR w."unwrappedAtBlock" IS NULL OR w."unwrappedAtBlock" >= p."blockNumber")
        )
    FROM page p
    ORDER BY p."blockTimestamp" DESC, p."txIndex" DESC, p."hashId", (p.type = 'HashBought') ASC, p."txId" ASC;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_wallet_activity_sepolia(
    p_wallet text,
    p_kinds text DEFAULT NULL::text,
    p_slug text DEFAULT NULL::text,
    p_limit integer DEFAULT 100,
    p_offset integer DEFAULT 0
)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockNumber" bigint, "blockTimestamp" timestamp with time zone, type text, kind text, value text, venue text, slug text, sha text, "txHash" text, "txId" text, "ethscriptionNumber" integer, "wrapTokens" text[])
 LANGUAGE sql
 STABLE
AS $function$
    WITH mine AS (
        (
            SELECT e.*, es."tokenId", es.sha, es.slug, k.kind, NULL::integer AS number
            FROM public.events_sepolia e
            JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active AND NOT c.hidden
            CROSS JOIN LATERAL (
                SELECT CASE
                    WHEN e.type = 'HashBought' THEN CASE WHEN e."to" = p_wallet THEN 'bought' ELSE 'sold' END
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
                    WHEN e."to" = p_wallet THEN 'received'
                    ELSE 'sent'
                END AS kind
            ) k
            WHERE e."from" = p_wallet AND e."from" <> '0x0000000000000000000000000000000000000000' AND e."from" <> '' AND e."from" <> e."to"
              AND (p_slug IS NULL OR es.slug = p_slug)
              AND (
                  NULLIF(p_kinds, '') IS NULL
                  OR k.kind = ANY (string_to_array(p_kinds, ','))
                  -- An auction won or sold is both
                  OR (e.venue = 'mingomart-auction' AND e.type = 'HashBought' AND 'auction' = ANY (string_to_array(p_kinds, ',')))
              )
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT p_offset + p_limit
        )
        UNION ALL
        (
            SELECT e.*, es."tokenId", es.sha, es.slug, k.kind, NULL::integer AS number
            FROM public.events_sepolia e
            JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
            JOIN public.collections_sepolia c ON c.slug = es.slug AND c.active AND NOT c.hidden
            CROSS JOIN LATERAL (
                SELECT CASE
                    WHEN e.type = 'HashBought' THEN CASE WHEN e."to" = p_wallet THEN 'bought' ELSE 'sold' END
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
                    WHEN e."to" = p_wallet THEN 'received'
                    ELSE 'sent'
                END AS kind
            ) k
            WHERE e."to" = p_wallet AND e."to" <> '0x0000000000000000000000000000000000000000' AND e."to" <> ''
              AND (p_slug IS NULL OR es.slug = p_slug)
              AND (
                  NULLIF(p_kinds, '') IS NULL
                  OR k.kind = ANY (string_to_array(p_kinds, ','))
                  -- An auction won or sold is both
                  OR (e.venue = 'mingomart-auction' AND e.type = 'HashBought' AND 'auction' = ANY (string_to_array(p_kinds, ',')))
              )
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT p_offset + p_limit
        )
    ),
    page AS (
        SELECT m.*
        FROM mine m
        ORDER BY m."blockTimestamp" DESC, m."txIndex" DESC, m."hashId", (m.type = 'HashBought') ASC, m."txId" ASC
        LIMIT p_limit OFFSET p_offset
    )
    SELECT p."hashId", p."from", p."to", p."tokenId", p."blockNumber", p."blockTimestamp", p.type, p.kind, p.value, p.venue,
        p.slug, p.sha, p."txHash", p."txId", p.number,
        (
            SELECT array_agg(w."wrapperContract" || ':' || w."wrapperTokenId")
            FROM public.wrapped_ethscriptions_sepolia w
            WHERE w."hashId" = p."hashId"
              AND (p."blockNumber" IS NULL OR w."wrappedAtBlock" IS NULL OR w."wrappedAtBlock" <= p."blockNumber")
              AND (p."blockNumber" IS NULL OR w."unwrappedAtBlock" IS NULL OR w."unwrappedAtBlock" >= p."blockNumber")
        )
    FROM page p
    ORDER BY p."blockTimestamp" DESC, p."txIndex" DESC, p."hashId", (p.type = 'HashBought') ASC, p."txId" ASC;
$function$;
