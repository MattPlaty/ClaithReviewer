BEGIN;

-- Match the existing retrieval foundation. The selected embedding model must
-- be qualified against the provisional 768-dimensional column before use.
DO $$
BEGIN
    IF to_regclass('public.deployments') IS NOT NULL
        OR to_regclass('public.consultancies') IS NOT NULL THEN
        RAISE EXCEPTION 'Use a new Cliath database; legacy data requires a reviewed migration';
    END IF;
END;
$$;

CREATE EXTENSION IF NOT EXISTS vector;

COMMIT;
