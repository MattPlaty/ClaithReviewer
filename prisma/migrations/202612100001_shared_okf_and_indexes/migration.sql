-- T07: Additive Shared OKF Tables & Vector Index Migration
-- Candidate Prisma migration: 202612100001_shared_okf_and_indexes
-- Target: PostgreSQL 18 + pgvector (cliath-dev-postgres-private, database: cliath)
-- Embeddings: gemini-embedding-001 (outputDimensionality: 768, europe-west2)

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Immutable Shared OKF Releases (Curated best-practice guidance; strictly separate from client evidence)
CREATE TABLE IF NOT EXISTS public.shared_knowledge_releases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    release_key TEXT NOT NULL UNIQUE,           -- e.g. 'cliath-okf-v0.2.0'
    framework_name TEXT NOT NULL,               -- e.g. 'Cliath'
    framework_version TEXT NOT NULL,            -- e.g. '0.2'
    source_uri TEXT NOT NULL,                   -- e.g. 'gs://cliath-knowledge-dev-482512/okf/v0.2/'
    source_sha256 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
    published_at TIMESTAMPTZ(6),
    created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

-- 2. Shared OKF Chunks (Hybrid keyword + pinned 768-dim vector search)
CREATE TABLE IF NOT EXISTS public.shared_knowledge_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    release_id UUID NOT NULL REFERENCES public.shared_knowledge_releases(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,                      -- e.g. 'O03', 'G04', 'D03', 'H03'
    card_type TEXT NOT NULL CHECK (card_type IN ('requirement', 'condition', 'guidance')),
    source_type TEXT NOT NULL DEFAULT 'shared_guidance' CHECK (source_type = 'shared_guidance'),
    source_anchor TEXT NOT NULL,                -- e.g. 'O03.md#minimum-conditions'
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    embedding_model TEXT NOT NULL,              -- e.g. 'gemini-embedding-001'
    embedding_version TEXT NOT NULL,            -- e.g. '001'
    embedding VECTOR(768) NOT NULL,
    search_vector TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    UNIQUE (release_id, card_id, chunk_index)
);

-- Indexes for exact-ID lookup, keyword search (GIN), and cosine vector search (HNSW)
CREATE INDEX IF NOT EXISTS idx_shared_chunks_release_card
    ON public.shared_knowledge_chunks (release_id, card_id);

CREATE INDEX IF NOT EXISTS idx_shared_chunks_search_vector
    ON public.shared_knowledge_chunks USING GIN (search_vector);

CREATE INDEX IF NOT EXISTS idx_shared_chunks_embedding_hnsw
    ON public.shared_knowledge_chunks USING hnsw (embedding vector_cosine_ops);

-- 3. Additive upgrades to existing Cliath tables (no duplicate GIN index on retrieval_chunks)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'agent_template_releases'
    ) THEN
        ALTER TABLE public.agent_template_releases
            ADD COLUMN IF NOT EXISTS shared_knowledge_release_id UUID
                REFERENCES public.shared_knowledge_releases(id),
            ADD COLUMN IF NOT EXISTS release_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'retrieval_chunks'
    ) THEN
        -- Existing keyword GIN index is project_chunk_keywords; add only the missing HNSW vector index
        CREATE INDEX IF NOT EXISTS idx_retrieval_chunks_embedding_hnsw
            ON public.retrieval_chunks USING hnsw (embedding vector_cosine_ops)
            WHERE embedding IS NOT NULL;
    END IF;
END $$;
