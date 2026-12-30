ALTER TABLE public.blocks
    ADD COLUMN "blockHash" text,
    ADD COLUMN "pendingBlockNumber" bigint,
    ADD COLUMN "pendingBlockHash" text,
    ADD CONSTRAINT blocks_pending_identity CHECK (
        ("pendingBlockNumber" IS NULL) = ("pendingBlockHash" IS NULL)
    );
