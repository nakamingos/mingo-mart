-- Replay checks only unresolved ownership events. Verified rows leave these indexes.
CREATE INDEX events_unclassified_ownership_tx_idx ON public.events ("txHash")
WHERE venue IS NULL AND type IN ('created', 'transfer');

CREATE INDEX events_sepolia_unclassified_ownership_tx_idx ON public.events_sepolia ("txHash")
WHERE venue IS NULL AND type IN ('created', 'transfer');
