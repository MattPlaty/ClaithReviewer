import { randomUUID } from "node:crypto";
import { evidenceReferenceTypes } from "../domain/evidence-reference.ts";
import type { EvidenceReference } from "../domain/evidence-reference.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError } from "./application-error.ts";
import type { Database } from "./database.ts";
import { readProject } from "./project-service.ts";
import { requireIdentifier, requireText } from "./validation.ts";

export async function listEvidenceReferences(database: Database, identity: VerifiedIdentity, projectIdentifier: string) {
  const projectId = requireIdentifier(projectIdentifier);

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);

    const references = await transaction.query<EvidenceReference>(
      `SELECT id, title, evidence_type AS "evidenceType", source_reference AS "sourceReference", note
       FROM project_evidence_references WHERE project_id = $1
       ORDER BY created_at DESC, id DESC`,
      [projectId],
    );
    return references.rows;
  }, projectId);
}

export async function addEvidenceReference(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, input: { title: unknown; evidenceType: unknown; sourceReference: unknown; note?: unknown }) {
  const projectId = requireIdentifier(projectIdentifier);
  const title = requireText(input.title, "Evidence title", 160);
  const sourceReference = requireText(input.sourceReference, "Evidence location", 500);
  const note = requireText(input.note === undefined ? "" : input.note, "Evidence note", 3000, true);
  const evidenceType = evidenceReferenceTypes.find((type) => type === input.evidenceType);
  if (!evidenceType) throw new ApplicationError(400, "invalid_evidence_type", "Choose an evidence type.");

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);

    // Lock the open project through insertion so closing it and adding a
    // reference cannot both proceed against the same stale project state.
    const reference = await transaction.query<EvidenceReference>(
      `INSERT INTO project_evidence_references (
         id, consultant_id, client_workspace_id, project_id, title, evidence_type, source_reference, note
       )
       SELECT $1, project.consultant_id, project.client_workspace_id, project.id, $3, $4, $5, $6
       FROM projects AS project WHERE project.id = $2 AND project.state = 'open'
       FOR SHARE OF project
       RETURNING id, title, evidence_type AS "evidenceType", source_reference AS "sourceReference", note`,
      [randomUUID(), projectId, title, evidenceType, sourceReference, note],
    );

    if (!reference.rows[0]) {
      throw new ApplicationError(409, "project_not_open", "Reopen the project before adding evidence references.");
    }

    return reference.rows[0];
  }, projectId);
}
