-- A collection's numbers for the stats bar on its page: volume (all time, 30 days, 7 days, 24 hours) and
-- sales, counted like get_total_volume (sale events, plus transfers that carried ETH and have no
-- sale event in the same transaction), in one pass; and how many wallets own its items.
--
-- An item's owner is whoever the Owned page shows it under: the seller while it's in a market's
-- escrow, the wrapper's holder while it's wrapped. Burn addresses don't count.

CREATE OR REPLACE FUNCTION public.fetch_collection_stats(p_slug text)
 RETURNS json
 LANGUAGE sql
 STABLE
AS $function$
    WITH sales AS (
        SELECT e."value"::numeric / 1e18 AS value, e."blockTimestamp"
        FROM public.events e
        JOIN public.ethscriptions es ON es."hashId" = e."hashId"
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
    ),
    owners AS (
        SELECT COUNT(DISTINCT CASE
            WHEN w."hashId" IS NOT NULL THEN w."wrappedOwner"
            WHEN c.address IS NOT NULL THEN p."prevOwner"
            ELSE p.owner
        END) AS n
        FROM public.ethscriptions p
        LEFT JOIN public.escrow_contracts c ON c.address = p.owner
        LEFT JOIN public.wrapped_ethscriptions w
          ON w."hashId" = p."hashId" AND w.active AND w."vaultAddress" = p.owner
        WHERE p.slug = p_slug
          AND p.owner NOT IN ('0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead')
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

CREATE OR REPLACE FUNCTION public.fetch_collection_stats_sepolia(p_slug text)
 RETURNS json
 LANGUAGE sql
 STABLE
AS $function$
    WITH sales AS (
        SELECT e."value"::numeric / 1e18 AS value, e."blockTimestamp"
        FROM public.events_sepolia e
        JOIN public.ethscriptions_sepolia es ON es."hashId" = e."hashId"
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
    ),
    owners AS (
        SELECT COUNT(DISTINCT CASE
            WHEN w."hashId" IS NOT NULL THEN w."wrappedOwner"
            WHEN c.address IS NOT NULL THEN p."prevOwner"
            ELSE p.owner
        END) AS n
        FROM public.ethscriptions_sepolia p
        LEFT JOIN public.escrow_contracts_sepolia c ON c.address = p.owner
        LEFT JOIN public.wrapped_ethscriptions_sepolia w
          ON w."hashId" = p."hashId" AND w.active AND w."vaultAddress" = p.owner
        WHERE p.slug = p_slug
          AND p.owner NOT IN ('0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead')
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

GRANT EXECUTE ON FUNCTION public.fetch_collection_stats(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fetch_collection_stats_sepolia(text) TO anon, authenticated;
