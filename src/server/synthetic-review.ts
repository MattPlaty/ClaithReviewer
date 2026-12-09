import { randomUUID } from "node:crypto";
import type { Database } from "./database.ts";
import { requireIdentifier } from "./validation.ts";

interface SyntheticCitation {
  evidenceVersionId: string;
  sourceAnchor: string;
}

interface StoredCitation extends SyntheticCitation {
  chunkId: string;
}

interface SyntheticDraft {
  worker: "synthetic-o03-v1";
  requirement: "O03";
  finding: "unknown";
  reason: string;
  citations: SyntheticCitation[];
}

interface AssignedTask {
  clientWorkspaceId: string;
  projectAgentId: string;
  state: string;
  input: { evidenceVersionIds: string[] };
  checkpoint: SyntheticDraft | Record<string, unknown>;
}

/** Development-only worker exercise. The caller supplies the trusted stored dispatch binding. */
export async function runSyntheticReview(database: Database, binding: {
  consultantId: string;
  projectId: string;
  taskId: string;
}) {
  const consultantId = requireIdentifier(binding.consultantId);
  const projectId = requireIdentifier(binding.projectId);
  const taskId = requireIdentifier(binding.taskId);

  return database.transaction(async (transaction) => {
    // Transaction-local context restricts every read and write through the worker's row policies.
    await transaction.query("SET LOCAL ROLE cliath_worker");
    await transaction.query(
      "SELECT set_config('cliath.actor_id', $1, true), set_config('cliath.project_id', $2, true)",
      [consultantId, projectId],
    );
    const assigned = await transaction.query<AssignedTask>(
      `SELECT task.client_workspace_id AS "clientWorkspaceId", task.project_agent_id AS "projectAgentId",
         task.state, task.input, task.checkpoint
       FROM agent_tasks AS task JOIN projects AS project ON project.id = task.project_id
       WHERE task.id = $1 AND task.project_id = $2 AND task.consultant_id = $3
         AND task.task_type = 'evidence_review' AND project.state = 'open'
       FOR UPDATE OF task`,
      [taskId, projectId, consultantId],
    );
    const task = assigned.rows[0];
    if (!task) throw new Error("The assigned development task is unavailable.");
    if (task.state === "succeeded" && task.checkpoint.worker === "synthetic-o03-v1") {
      return task.checkpoint as SyntheticDraft;
    }
    if (task.state !== "pending_dispatch" && task.state !== "queued") {
      throw new Error("The assigned development task cannot be started.");
    }

    const versions = task.input.evidenceVersionIds;
    if (versions.length !== 1) throw new Error("The development exercise requires one synthetic version.");
    const citationResult = await transaction.query<StoredCitation>(
      `SELECT evidence.id AS "evidenceVersionId", chunk.source_anchor AS "sourceAnchor", chunk.id AS "chunkId"
       FROM evidence_versions AS evidence JOIN retrieval_chunks AS chunk
         ON chunk.evidence_version_id = evidence.id AND chunk.project_id = evidence.project_id
       WHERE evidence.id = $1 AND evidence.project_id = $2 AND evidence.consultant_id = $3
         AND cliath_current_evidence_version(evidence.id) AND evidence.storage_bucket = 'synthetic-private-bucket'
         AND evidence.storage_object LIKE 'synthetic/%' AND chunk.embedding_model = 'synthetic-model'
       ORDER BY chunk.source_anchor, chunk.id LIMIT 1`,
      [versions[0], projectId, consultantId],
    );
    const citation = citationResult.rows[0];
    if (!citation) throw new Error("The selected synthetic evidence is unavailable.");

    const draft: SyntheticDraft = {
      worker: "synthetic-o03-v1",
      requirement: "O03",
      finding: "unknown",
      reason: "Synthetic review only. Verify the work-order outcome against its recorded evidence.",
      citations: [{ evidenceVersionId: citation.evidenceVersionId, sourceAnchor: citation.sourceAnchor }],
    };
    await transaction.query("UPDATE agent_tasks SET state = 'running' WHERE id = $1", [taskId]);

    // The result, pinned extract, task completion and reservation release commit together.
    const assessmentId = randomUUID();
    const findingId = randomUUID();
    await transaction.query(
      `INSERT INTO project_assessments (id, consultant_id, client_workspace_id, project_id, task_id, title)
       VALUES ($1, $2, $3, $4, $5, 'Synthetic work-order assessment')`,
      [assessmentId, consultantId, task.clientWorkspaceId, projectId, taskId],
    );
    await transaction.query(
      `INSERT INTO assessment_findings (id, consultant_id, project_id, assessment_id, position,
         criterion_reference, title, outcome, interpretation, action)
       VALUES ($1, $2, $3, $4, 1, $5, 'Work-order closure', $6, $7,
         'Check the completion record against the intended maintenance outcome.')`,
      [findingId, consultantId, projectId, assessmentId, draft.requirement, draft.finding, draft.reason],
    );
    await transaction.query(
      `INSERT INTO assessment_citations (finding_id, chunk_id, consultant_id, project_id)
       VALUES ($1, $2, $3, $4)`,
      [findingId, citation.chunkId, consultantId, projectId],
    );
    await transaction.query(
      `INSERT INTO project_memory_entries (
         id, consultant_id, client_workspace_id, project_id, project_agent_id, kind, content
       ) VALUES ($1, $2, $3, $4, $5, 'agent_message', $6)`,
      [randomUUID(), consultantId, task.clientWorkspaceId, projectId, task.projectAgentId,
        `O03 draft: ${draft.reason}\nEvidence ${citation.evidenceVersionId} · ${citation.sourceAnchor}`],
    );
    await transaction.query(
      `INSERT INTO usage_events (id, consultant_id, project_id, task_id, event_key, kind, tokens, cost_gbp)
       SELECT $1, consultant_id, project_id, task_id, 'synthetic-release', 'released', tokens, cost_gbp
       FROM usage_events WHERE task_id = $2 AND kind = 'reserved'`,
      [randomUUID(), taskId],
    );
    await transaction.query("UPDATE agent_tasks SET state = 'succeeded', checkpoint = $2::jsonb WHERE id = $1",
      [taskId, JSON.stringify(draft)]);
    return draft;
  });
}
