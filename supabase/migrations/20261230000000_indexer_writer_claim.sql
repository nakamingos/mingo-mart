-- One designated host per network. The host's filesystem lock controls which
-- process may use the claim, so container restarts do not require a timed lease.
CREATE TABLE public.indexer_writer_claims (
    network bigint PRIMARY KEY,
    "writerId" uuid NOT NULL
);

ALTER TABLE public.indexer_writer_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.indexer_writer_claims FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.indexer_writer_claims TO service_role;
