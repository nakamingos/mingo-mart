-- Collection groups: pages like a collection's for the items numbered under 100, 1,000, 10,000
-- and 100,000 (ethscription numbers) in Mingo Mart's collections: sub100, sub1k, sub10k and
-- sub100k (/sub100 …). Each group includes the ones under it, so sub10k includes sub1k. The home
-- page's Early Inscriptions bars read the same tables (fetch_home's 'early', in
-- 20261215020000_home_floor_history.sql).
--
-- Ethscription numbers aren't stored. They go in (block, transaction index) order, so an item is
-- under N when it was inscribed before ethscription N: collection_groups has those positions
-- (from api.ethscriptions.com; they never change), and early_items has the position of every item
-- inscribed before ethscription 100,000 (from its "created" event), kept up to date by triggers on
-- events and ethscriptions. Only items in active collections count (collection_group_items).
--
-- The group functions are the collection page's, for a group's items:
--   fetch_collection_groups                      the groups, their sizes and banner previews
--   fetch_group_with_listings_and_bids           fetch_ethscriptions_with_listings_and_bids
--   fetch_group_owned_with_listings_and_bids     fetch_ethscriptions_owned_with_listings_and_bids
--   fetch_group_events                           fetch_events
--   fetch_group_top_sales                        fetch_top_sales (with each sale's collection)
--   fetch_group_stats                            fetch_collection_stats
--   fetch_group_all_with_pagination              fetch_all_with_pagination (no trait filters;
--                                                ties, and the default, in ethscription order)
-- Each item comes with its ethscription number, which the group pages show in place of its token
-- ID (that's per collection).
-- Mainnet only: there are no early ethscriptions on Sepolia.

-- The groups: each ends where ethscription number `under` is
CREATE TABLE IF NOT EXISTS public.collection_groups (
    slug text PRIMARY KEY,
    under integer NOT NULL UNIQUE,
    block bigint NOT NULL,
    tx_index bigint NOT NULL
);

INSERT INTO public.collection_groups (slug, under, block, tx_index) VALUES
    ('sub100', 100, 17483514, 172),
    ('sub1k', 1000, 17495277, 144),
    ('sub10k', 10000, 17495607, 140),
    ('sub100k', 100000, 17518107, 144)
ON CONFLICT (slug) DO UPDATE SET under = EXCLUDED.under, block = EXCLUDED.block, tx_index = EXCLUDED.tx_index;

-- Every item inscribed before ethscription 100,000, where it was inscribed, its collection, and
-- its ethscription number (from api.ethscriptions.com: 20261215010100_early_item_numbers.sql; null
-- for an item added since, until it's filled in)
CREATE TABLE IF NOT EXISTS public.early_items (
    "hashId" text PRIMARY KEY,
    slug text,
    block bigint NOT NULL,
    tx_index bigint NOT NULL,
    number integer
);

CREATE INDEX IF NOT EXISTS early_items_position_idx ON public.early_items (block, tx_index);

ALTER TABLE public.collection_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.collection_groups;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.early_items;
CREATE POLICY "Enable read access for all users" ON public.collection_groups FOR SELECT USING (true);
CREATE POLICY "Enable read access for all users" ON public.early_items FOR SELECT USING (true);
REVOKE ALL ON TABLE public.collection_groups, public.early_items FROM anon, authenticated;
GRANT SELECT ON TABLE public.collection_groups, public.early_items TO anon, authenticated;
GRANT ALL ON TABLE public.collection_groups, public.early_items TO service_role;

INSERT INTO public.early_items ("hashId", slug, block, tx_index)
SELECT DISTINCT ON (e."hashId") e."hashId", es.slug, e."blockNumber", e."txIndex"
FROM public.events e
LEFT JOIN public.ethscriptions es ON es."hashId" = e."hashId"
WHERE e.type = 'created'
  AND e."blockNumber" <= 17518107
  AND (e."blockNumber", e."txIndex") < (17518107::bigint, 144::bigint)
ORDER BY e."hashId", e."blockNumber", e."txIndex"
ON CONFLICT ("hashId") DO UPDATE SET slug = EXCLUDED.slug, block = EXCLUDED.block, tx_index = EXCLUDED.tx_index;

-- An early item's "created" event recorded (or its position corrected): note it. Its
-- ethscriptions row may come before or after the event; whichever is second fills in the slug.
CREATE OR REPLACE FUNCTION public.early_items_on_created_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.early_items ei
        WHERE ei."hashId" = OLD."hashId"
          AND NOT EXISTS (
              SELECT 1 FROM public.events e
              WHERE e."hashId" = OLD."hashId" AND e.type = 'created' AND e."txId" <> OLD."txId"
          );
        RETURN NULL;
    END IF;

    IF (NEW."blockNumber", NEW."txIndex") < (SELECT g.block, g.tx_index FROM public.collection_groups g ORDER BY g.under DESC LIMIT 1) THEN
        INSERT INTO public.early_items ("hashId", slug, block, tx_index)
        VALUES (NEW."hashId", (SELECT es.slug FROM public.ethscriptions es WHERE es."hashId" = NEW."hashId"), NEW."blockNumber", NEW."txIndex")
        ON CONFLICT ("hashId") DO UPDATE SET slug = EXCLUDED.slug, block = EXCLUDED.block, tx_index = EXCLUDED.tx_index;
    END IF;
    RETURN NULL;
END;
$function$;

-- An item added, moved to another collection, or removed
CREATE OR REPLACE FUNCTION public.early_items_on_ethscription()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM public.early_items WHERE "hashId" = OLD."hashId";
    ELSE
        UPDATE public.early_items SET slug = NEW.slug
        WHERE "hashId" = NEW."hashId" AND slug IS DISTINCT FROM NEW.slug;
    END IF;
    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.early_items_on_created_event(), public.early_items_on_ethscription() FROM PUBLIC, anon, authenticated;

-- Only early "created" events fire it (none come in as new blocks are indexed)
DROP TRIGGER IF EXISTS early_items_created_event ON public.events;
CREATE TRIGGER early_items_created_event
    AFTER INSERT OR UPDATE OF "blockNumber", "txIndex", type ON public.events
    FOR EACH ROW
    WHEN (NEW.type = 'created' AND NEW."blockNumber" <= 17518107)
    EXECUTE FUNCTION public.early_items_on_created_event();

DROP TRIGGER IF EXISTS early_items_created_event_deleted ON public.events;
CREATE TRIGGER early_items_created_event_deleted
    AFTER DELETE ON public.events
    FOR EACH ROW
    WHEN (OLD.type = 'created' AND OLD."blockNumber" <= 17518107)
    EXECUTE FUNCTION public.early_items_on_created_event();

DROP TRIGGER IF EXISTS early_items_ethscription ON public.ethscriptions;
CREATE TRIGGER early_items_ethscription
    AFTER INSERT OR UPDATE OF slug OR DELETE ON public.ethscriptions
    FOR EACH ROW
    EXECUTE FUNCTION public.early_items_on_ethscription();

-- A group's items in active collections, with where each was inscribed and its number
DROP FUNCTION IF EXISTS public.collection_group_items(text);
CREATE FUNCTION public.collection_group_items(p_group text)
 RETURNS TABLE("hashId" text, slug text, block bigint, tx_index bigint, number integer)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT ei."hashId", ei.slug, ei.block, ei.tx_index, ei.number
    FROM public.collection_groups g
    JOIN public.early_items ei ON (ei.block, ei.tx_index) < (g.block, g.tx_index)
    JOIN public.collections c ON c.slug = ei.slug AND c.active
    WHERE g.slug = p_group;
$function$;

-- The groups, smallest first: how many items each has, which collections they're from, and 20 at
-- random for its page's banner (as fetch_collections_with_previews picks a collection's)
CREATE OR REPLACE FUNCTION public.fetch_collection_groups()
 RETURNS json
 LANGUAGE sql
 STABLE
AS $function$
    SELECT COALESCE(json_agg(json_build_object(
        'slug', g.slug,
        'under', g.under,
        'supply', s.supply,
        'slugs', s.slugs,
        'previews', COALESCE((
            SELECT json_agg(json_build_object('hashId', es."hashId", 'tokenId', es."tokenId", 'slug', es.slug, 'sha', es.sha))
            FROM (
                SELECT gi."hashId" FROM public.collection_group_items(g.slug) gi
                ORDER BY random()
                LIMIT 20
            ) r
            JOIN public.ethscriptions es ON es."hashId" = r."hashId"
        ), '[]'::json)
    ) ORDER BY g.under), '[]'::json)
    FROM public.collection_groups g
    CROSS JOIN LATERAL (
        SELECT COUNT(*) AS supply, COALESCE(json_agg(DISTINCT gi.slug), '[]'::json) AS slugs
        FROM public.collection_group_items(g.slug) gi
    ) s;
$function$;

-- An item's place in ethscription number order (block, then transaction index), as one number:
-- the group pages' "number" sort and their tie-break, in place of the token ID
CREATE OR REPLACE FUNCTION public.early_position(block bigint, tx_index bigint)
 RETURNS bigint
 LANGUAGE sql
 IMMUTABLE
AS $function$
    SELECT block * 100000 + tx_index;
$function$;

-- What's for sale, bid on or auctioned in the group: each of its collections' (the same function
-- as their pages), keeping the group's items, each with its position and ethscription number
CREATE OR REPLACE FUNCTION public.fetch_group_with_listings_and_bids(p_group text)
 RETURNS TABLE(ethscription json)
 LANGUAGE sql
AS $function$
    WITH items AS MATERIALIZED (
        SELECT gi."hashId", gi.slug, public.early_position(gi.block, gi.tx_index) AS position, gi.number
        FROM public.collection_group_items(p_group) gi
    )
    SELECT (r.ethscription::jsonb || jsonb_build_object('position', i.position, 'ethscriptionNumber', i.number))::json
    FROM (SELECT DISTINCT items.slug FROM items) s
    CROSS JOIN LATERAL public.fetch_ethscriptions_with_listings_and_bids(s.slug) r
    JOIN items i ON i."hashId" = r.ethscription -> 'ethscription' ->> 'hashId';
$function$;

-- An address's items in the group, as its collections' Owned grids have them, each with its
-- position and ethscription number
CREATE OR REPLACE FUNCTION public.fetch_group_owned_with_listings_and_bids(address text, p_group text)
 RETURNS TABLE(ethscription json)
 LANGUAGE sql
 STABLE
AS $function$
    WITH items AS MATERIALIZED (
        SELECT gi."hashId", gi.slug, public.early_position(gi.block, gi.tx_index) AS position, gi.number
        FROM public.collection_group_items(p_group) gi
    )
    SELECT (r.ethscription::jsonb || jsonb_build_object('position', i.position, 'ethscriptionNumber', i.number))::json
    FROM (SELECT DISTINCT items.slug FROM items) s
    CROSS JOIN LATERAL public.fetch_ethscriptions_owned_with_listings_and_bids(fetch_group_owned_with_listings_and_bids.address, s.slug) r
    JOIN items i ON i."hashId" = r.ethscription -> 'ethscription' ->> 'hashId'
    -- A stable order, so the rows can be fetched in pages
    ORDER BY i.position;
$function$;

-- The group's biggest sales, counted like fetch_top_sales, with each one's collection and number
CREATE OR REPLACE FUNCTION public.fetch_group_top_sales(p_limit integer, p_group text)
 RETURNS TABLE("hashId" text, "tokenId" bigint, "ethscriptionNumber" integer, sha text, slug text, value numeric, "blockTimestamp" timestamp with time zone, "txHash" text, type text)
 LANGUAGE sql
 STABLE
AS $function$
    WITH top AS (
        SELECT e."hashId", gi.number, e."value"::numeric / 1e18 AS value, e."blockTimestamp", e."txHash", e.type
        FROM public.collection_group_items(p_group) gi
        JOIN public.events e ON e."hashId" = gi."hashId"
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
        ORDER BY e."value"::numeric DESC, e."blockTimestamp" DESC
        LIMIT p_limit
    )
    SELECT top."hashId", es."tokenId", top.number, es.sha, es.slug, top.value, top."blockTimestamp", top."txHash", top.type
    FROM top
    JOIN public.ethscriptions es ON es."hashId" = top."hashId"
    ORDER BY top.value DESC, top."blockTimestamp" DESC;
$function$;

-- The group's numbers for its stats bar, counted like fetch_collection_stats
CREATE OR REPLACE FUNCTION public.fetch_group_stats(p_group text)
 RETURNS json
 LANGUAGE sql
 STABLE
AS $function$
    WITH items AS MATERIALIZED (
        SELECT gi."hashId" FROM public.collection_group_items(p_group) gi
    ),
    sales AS (
        SELECT e."value"::numeric / 1e18 AS value, e."blockTimestamp"
        FROM items i
        JOIN public.events e ON e."hashId" = i."hashId"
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
    owners AS (
        SELECT COUNT(DISTINCT CASE
            WHEN w."hashId" IS NOT NULL THEN w."wrappedOwner"
            WHEN c.address IS NOT NULL THEN p."prevOwner"
            ELSE p.owner
        END) AS n
        FROM items i
        JOIN public.ethscriptions p ON p."hashId" = i."hashId"
        LEFT JOIN public.escrow_contracts c ON c.address = p.owner
        LEFT JOIN public.wrapped_ethscriptions w
          ON w."hashId" = p."hashId" AND w.active AND w."vaultAddress" = p.owner
        WHERE p.owner NOT IN ('0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead')
    )
    SELECT json_build_object(
        'volume', COALESCE((SELECT SUM(value) FROM sales), 0),
        'sales', (SELECT COUNT(*) FROM sales),
        'volume7d', COALESCE((SELECT SUM(value) FROM sales WHERE "blockTimestamp" > now() - interval '7 days'), 0),
        'volume30d', COALESCE((SELECT SUM(value) FROM sales WHERE "blockTimestamp" > now() - interval '30 days'), 0),
        'volume24h', COALESCE((SELECT SUM(value) FROM sales WHERE "blockTimestamp" > now() - interval '24 hours'), 0),
        'owners', (SELECT n FROM owners)
    );
$function$;

CREATE OR REPLACE FUNCTION public.fetch_group_events(p_limit integer, p_type text DEFAULT NULL::text, p_group text DEFAULT 'sub100'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text, "ethscriptionNumber" integer)
 LANGUAGE plpgsql
 STABLE
AS $function$
-- A group's Recent Activity: fetch_events for the group's items (collection_group_items) instead
-- of one collection's, with each item's ethscription number. Newest first. Within a block, the later transaction first; within a
-- transaction, item by item (one transaction can buy several), each item's transfer before its
-- sale, so read oldest to newest it's bought, then transferred.
--
-- Events don't carry their collection, so one query can't be fast for every collection: a busy
-- collection's newest events are found by scanning everyone's newest events, a small (or rarely
-- active) one's by going through its items. So: look in the newest 5000 events (of the type),
-- ties at the edge included; if the collection has enough there, answer from them, otherwise go
-- item by item. Queries are built per call (EXECUTE) so they're planned for this collection.
DECLARE
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_type_filter text := CASE WHEN p_type IS NULL THEN '' ELSE ' AND e.type = $1' END;
    v_cutoff timestamp with time zone;
    v_found integer;
BEGIN
    IF v_needed = 0 THEN
        RETURN;
    END IF;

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
    USING p_type, 5000 - 1;

    IF v_cutoff IS NOT NULL THEN
        EXECUTE format($q$
            SELECT count(*)
            FROM public.events e
            INNER JOIN public.collection_group_items($2) gi ON gi."hashId" = e."hashId"
            INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
            WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
              AND e."blockTimestamp" >= $3
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
        $q$, v_type_filter)
        INTO v_found
        USING p_type, p_group, v_cutoff;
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
    ELSE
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
    END IF;
END;
$function$;

-- A page of the group's All grid, as fetch_all_with_pagination has a collection's (the same
-- columns, plus each item's position and ethscription number), without trait filters (p_filters is
-- ignored: the group mixes collections). 'id', the default (and anything unknown), sorts in
-- ethscription number order, oldest first, which also breaks ties; rank sorts are left out.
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
            SELECT jsonb_agg(to_jsonb(p) - 'n' ORDER BY p.n)
            FROM page p
            WHERE p.n > p_from_num AND p.n <= p_to_num + 1
        ), '[]'::jsonb),
        'total_count', (SELECT COUNT(*) FROM items)
    );
$function$;
