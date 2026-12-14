-- fetch_top_sales for the Top Sales row on a collection's page: the collection's biggest sales,
-- counted like fetch_collection_stats (sale events, plus transfers that carried ETH and have no sale
-- event in the same transaction), biggest first, then newest first.
--
-- It now picks the top sales from two indexes (items by slug, and events_sales_idx: 6 MB, every
-- column it needs), then reads just those items' rows. Before, it read the events table: 6.3 s on
-- prod for Call Data Comrades when its pages weren't in memory, 0.12 s when they were; reading every
-- item's row for its sha still took 3 s cold.
-- It returns each item's sha for its image, and no longer the sale's from and to (unused). A
-- collection is required (nothing asked for all of them).

DROP FUNCTION IF EXISTS public.fetch_top_sales(integer, text);
DROP FUNCTION IF EXISTS public.fetch_top_sales_sepolia(integer, text);

CREATE FUNCTION public.fetch_top_sales(p_limit integer, p_slug text)
 RETURNS TABLE("hashId" text, "tokenId" bigint, sha text, value numeric, "blockTimestamp" timestamp with time zone, "txHash" text, type text)
 LANGUAGE sql
 STABLE
AS $function$
    -- The top sales from the two indexes (the collection's items by slug, and sales); then the
    -- number and sha of just those items
    WITH top AS (
        SELECT e."hashId", e."value"::numeric / 1e18 AS value, e."blockTimestamp", e."txHash", e.type
        FROM public.ethscriptions es
        JOIN public.events e ON e."hashId" = es."hashId"
        WHERE es.slug = p_slug
          AND (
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
    SELECT top."hashId", es."tokenId", es.sha, top.value, top."blockTimestamp", top."txHash", top.type
    FROM top
    JOIN public.ethscriptions es ON es."hashId" = top."hashId"
    ORDER BY top.value DESC, top."blockTimestamp" DESC;
$function$;

CREATE FUNCTION public.fetch_top_sales_sepolia(p_limit integer, p_slug text)
 RETURNS TABLE("hashId" text, "tokenId" bigint, sha text, value numeric, "blockTimestamp" timestamp with time zone, "txHash" text, type text)
 LANGUAGE sql
 STABLE
AS $function$
    -- The top sales from the two indexes (the collection's items by slug, and sales); then the
    -- number and sha of just those items
    WITH top AS (
        SELECT e."hashId", e."value"::numeric / 1e18 AS value, e."blockTimestamp", e."txHash", e.type
        FROM public.ethscriptions_sepolia es
        JOIN public.events_sepolia e ON e."hashId" = es."hashId"
        WHERE es.slug = p_slug
          AND (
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
        ORDER BY e."value"::numeric DESC, e."blockTimestamp" DESC
        LIMIT p_limit
    )
    SELECT top."hashId", es."tokenId", es.sha, top.value, top."blockTimestamp", top."txHash", top.type
    FROM top
    JOIN public.ethscriptions_sepolia es ON es."hashId" = top."hashId"
    ORDER BY top.value DESC, top."blockTimestamp" DESC;
$function$;

GRANT EXECUTE ON FUNCTION public.fetch_top_sales(integer, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fetch_top_sales_sepolia(integer, text) TO anon, authenticated;
