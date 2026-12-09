import type { Database, Queryable } from "./database.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError } from "./application-error.ts";
import { readProject } from "./project-service.ts";
import { requireIdentifier, requireText } from "./validation.ts";

interface EvidenceSearch {
  query: unknown;
  embedding?: number[];
  embeddingModel?: string;
  embeddingVersion?: string;
  evidenceVersionIds?: string[];
  includeSourceMetadata?: boolean;
}

export interface EvidenceSearchResult {
  id: string;
  evidenceVersionId: string;
  title: string;
  sourceAnchor: string;
  content: string;
  score: number;
}

/**
 * Authorise the candidate set before keyword and semantic ranking, preserving
 * the original foundation's reciprocal-rank fusion approach.
 */
export async function searchProjectEvidence(
  database: Database,
  identity: VerifiedIdentity,
  projectIdentifier: string,
  search: EvidenceSearch,
) {
  const projectId = requireIdentifier(projectIdentifier);
  const searchText = requireText(search.query, "Search", 2000);
  if (search.embedding && (search.embedding.length !== 768 ||
      search.embedding.some((coordinate) => !Number.isFinite(coordinate)) ||
      !search.embeddingModel || !search.embeddingVersion)) {
    throw new ApplicationError(400, "invalid_embedding", "The search representation is invalid.");
  }

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);
    await readProject(databaseTransaction, projectId);
    return searchEvidenceInProject(databaseTransaction, account.accountId, projectId, searchText, search);
  }, projectId);
}

/** Use inside an authorised project transaction. An empty version list has no candidates. */
export async function searchEvidenceInProject(databaseTransaction: Queryable, accountId: string, projectId: string,
  searchText: string, search: Omit<EvidenceSearch, "query">): Promise<EvidenceSearchResult[]> {
  const selectedVersions = search.evidenceVersionIds?.map(requireIdentifier);
  const embeddingParameter = search.embedding ? `[${search.embedding.join(",")}]` : null;
  const results = await databaseTransaction.query<EvidenceSearchResult>(
      `WITH authorised AS MATERIALIZED (
         SELECT chunk.id, chunk.content, chunk.source_anchor, chunk.evidence_version_id,
           evidence.title, chunk.embedding,
           CASE WHEN $8::boolean THEN chunk.search_vector || to_tsvector('english', evidence.title || ' ' || chunk.source_anchor)
             ELSE chunk.search_vector END AS search_vector
         FROM retrieval_chunks AS chunk
         JOIN evidence_versions AS evidence
           ON evidence.id = chunk.evidence_version_id
           AND evidence.consultant_id = chunk.consultant_id
           AND evidence.client_workspace_id = chunk.client_workspace_id
           AND evidence.project_id = chunk.project_id
         WHERE chunk.consultant_id = $1 AND chunk.project_id = $2
           AND cliath_current_evidence_version(evidence.id)
           AND ($7::jsonb IS NULL OR evidence.id IN (
             SELECT selected_id::uuid FROM jsonb_array_elements_text($7::jsonb) AS selected_id
           ))
           AND ($4::text IS NULL OR
             (chunk.embedding_model = $5 AND chunk.embedding_version = $6))
       ), keyword_ranking AS (
         SELECT id, row_number() OVER (
           ORDER BY ts_rank_cd(search_vector, websearch_to_tsquery('english', $3)) DESC, id
         ) AS rank
         FROM authorised WHERE search_vector @@ websearch_to_tsquery('english', $3)
       ), semantic_ranking AS (
         SELECT id, row_number() OVER (ORDER BY embedding <=> $4::vector(768), id) AS rank
         FROM authorised WHERE $4::text IS NOT NULL AND embedding IS NOT NULL
       ), fused_ranking AS (
         SELECT coalesce(keyword.id, semantic.id) AS id,
           coalesce(1.0 / (60 + keyword.rank), 0) +
           coalesce(1.0 / (60 + semantic.rank), 0) AS score
         FROM keyword_ranking AS keyword
         FULL JOIN semantic_ranking AS semantic ON semantic.id = keyword.id
       )
       SELECT authorised.id, authorised.evidence_version_id AS "evidenceVersionId",
         authorised.source_anchor AS "sourceAnchor", authorised.title, authorised.content, fused.score::float8
       FROM fused_ranking AS fused JOIN authorised ON authorised.id = fused.id
       ORDER BY fused.score DESC, authorised.id LIMIT 50`,
      [accountId, projectId, searchText, embeddingParameter,
        search.embeddingModel ?? null, search.embeddingVersion ?? null,
        selectedVersions ? JSON.stringify(selectedVersions) : null, search.includeSourceMetadata ?? false],
  );
  return results.rows;
}
