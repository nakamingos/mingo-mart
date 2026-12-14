-- Sale events only (sales, and transfers that carried ETH): about 29k of the 172k events, in a 6 MB
-- index, so fetch_collection_stats reads a small index instead of the events table. On the free
-- plan's small memory, the table's pages were slow even when cached (8 s once on prod, 0.2 s warm).
--
-- Built on prod with CREATE INDEX CONCURRENTLY first, so this is a no-op there.

CREATE INDEX IF NOT EXISTS events_sales_idx ON public.events ("hashId") INCLUDE ("blockTimestamp", value, type, "txHash")
  WHERE type = 'HashBought' OR (type = 'transfer' AND value::numeric <> 0);
