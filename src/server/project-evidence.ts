import { randomUUID } from "node:crypto";
import type { ProjectEvidenceVersion } from "../domain/project-evidence.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError, unavailableResource } from "./application-error.ts";
import type { Database, Queryable } from "./database.ts";
import { evidenceHash, inspectEvidenceUpload } from "./evidence-content.ts";
import type { InspectedEvidence } from "./evidence-content.ts";
import type { EvidenceStorage } from "./evidence-storage.ts";
import { readProject } from "./project-service.ts";
import { requireIdentifier } from "./validation.ts";

const evidenceProjection = `evidence.id, evidence.document_id AS "documentId", evidence.version, evidence.title,
  evidence.media_type AS "mediaType", evidence.byte_size::integer AS "byteSize", evidence.state,
  evidence.version = (
    SELECT max(other.version) FROM evidence_versions AS other
    WHERE other.project_id = evidence.project_id AND other.document_id = evidence.document_id
  ) AS latest, to_json(evidence.created_at) AS "createdAt"`;

interface EvidenceUpload {
  id: string;
  baseVersionId: string | null;
  filename: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  bucket: string;
  object: string;
}

interface EvidenceFile extends ProjectEvidenceVersion {
  bucket: string;
  object: string;
  generation: string;
  sha256: string;
}

const reservationProjection = `id, base_version_id AS "baseVersionId", filename, media_type AS "mediaType",
  byte_size AS "byteSize", source_sha256 AS sha256, storage_bucket AS bucket, storage_object AS object`;

async function getEvidenceVersion(transaction: Queryable, id: string) {
  const result = await transaction.query<ProjectEvidenceVersion>(
    `SELECT ${evidenceProjection} FROM evidence_versions AS evidence WHERE evidence.id = $1`, [id],
  );
  return result.rows[0];
}

export async function listProjectEvidence(database: Database, identity: VerifiedIdentity, projectIdentifier: string) {
  const projectId = requireIdentifier(projectIdentifier);
  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    const versions = await transaction.query<ProjectEvidenceVersion>(
      `SELECT ${evidenceProjection}, processing.outcome AS "processingOutcome" FROM evidence_versions AS evidence
       JOIN project_evidence_uploads AS upload ON upload.id = evidence.id
       LEFT JOIN cliath_evidence_processing_outcomes($1) AS processing ON processing.evidence_version_id = evidence.id
       WHERE evidence.project_id = $1 ORDER BY evidence.created_at DESC, evidence.id DESC`,
      [projectId],
    );
    return versions.rows;
  }, projectId);
}

function changedBase(): never {
  throw new ApplicationError(409, "evidence_base_changed", "A newer version exists. Reload and replace the current version.");
}

async function reserveUpload(database: Database, identity: VerifiedIdentity, projectId: string, requestId: string,
  baseVersionId: string | null, file: InspectedEvidence, bucket: string) {
  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    const projects = await transaction.query<{ id: string; state: string; clientWorkspaceId: string }>(
      `SELECT id, state, client_workspace_id AS "clientWorkspaceId" FROM projects WHERE id = $1 FOR UPDATE`, [projectId],
    );
    const project = projects.rows[0] ?? unavailableResource();

    const existing = await transaction.query<EvidenceUpload>(
      `SELECT ${reservationProjection} FROM project_evidence_uploads WHERE project_id = $1 AND request_id = $2`,
      [projectId, requestId],
    );
    const saved = existing.rows[0];
    if (saved) {
      if (saved.baseVersionId !== baseVersionId || saved.filename !== file.filename || saved.mediaType !== file.mediaType ||
        saved.byteSize !== file.bytes.length || saved.sha256 !== file.sha256 || saved.bucket !== bucket) {
        throw new ApplicationError(409, "evidence_upload_mismatch", "This upload identifier already belongs to a different file.");
      }
      const completed = await getEvidenceVersion(transaction, saved.id);
      if (completed) return { reservation: saved, completed };
    }

    if (project.state !== "open") {
      throw new ApplicationError(409, "evidence_project_not_open", "Reopen the project before uploading evidence.");
    }

    const baseVersion = baseVersionId ? await getEvidenceVersion(transaction, baseVersionId) ?? unavailableResource() : null;
    if (baseVersion && !baseVersion.latest) changedBase();
    if (saved) return { reservation: saved };

    const id = randomUUID();
    const object = `projects/${projectId}/evidence/${id}`;
    const reservationResult = await transaction.query<EvidenceUpload>(
      `INSERT INTO project_evidence_uploads (
         id, consultant_id, client_workspace_id, project_id, request_id, document_id, base_version_id, filename,
         media_type, byte_size, source_sha256, storage_bucket, storage_object
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING ${reservationProjection}`,
      [id, account.accountId, project.clientWorkspaceId, projectId, requestId, baseVersion?.documentId ?? id,
        baseVersionId, file.filename, file.mediaType, file.bytes.length, file.sha256, bucket, object],
    );
    return { reservation: reservationResult.rows[0] };
  }, projectId);
}

export async function uploadProjectEvidence(database: Database, identity: VerifiedIdentity, projectIdentifier: string,
  storage: EvidenceStorage, request: Request) {
  const projectId = requireIdentifier(projectIdentifier);
  const requestId = requireIdentifier(request.headers.get("Idempotency-Key"));
  const replaces = request.headers.get("X-Cliath-Replaces");
  const baseVersionId = replaces === null ? null : requireIdentifier(replaces);

  // The request body is consumed only after confirming project authority.
  await withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
  }, projectId);

  const file = await inspectEvidenceUpload(request);
  const { reservation, completed } = await reserveUpload(database, identity, projectId, requestId, baseVersionId, file, storage.bucket);
  if (completed) return { file: completed, created: false };

  const stored = await storage.create(reservation.object, file.bytes, file.mediaType);
  if (stored.byteSize !== reservation.byteSize || (stored.reused && evidenceHash(
    await storage.read(reservation.object, stored.generation, reservation.byteSize),
  ) !== reservation.sha256)) {
    throw new ApplicationError(409, "evidence_object_mismatch", "The stored object does not match the reserved original.");
  }

  try {
    return await withAccountContext(database, identity, async (transaction, account) => {
      requireConsultant(account);
      await transaction.query("SELECT cliath_finish_evidence_upload($1, $2, $3::jsonb)",
        [reservation.id, stored.generation, JSON.stringify(file.extracts)]);
      const saved = await getEvidenceVersion(transaction, reservation.id) ?? unavailableResource();
      return { file: saved, created: !stored.reused };
    }, projectId);
  } catch (error) {
    if (error instanceof Error && error.message === "evidence_base_changed") changedBase();
    if (error instanceof Error && error.message === "evidence_project_not_open") {
      throw new ApplicationError(409, "evidence_project_not_open", "Reopen the project and retry this upload.");
    }
    throw error;
  }
}

export async function readProjectEvidenceExtracts(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, evidenceIdentifier: string, chunkIdentifier?: string) {
  const projectId = requireIdentifier(projectIdentifier);
  const evidenceId = requireIdentifier(evidenceIdentifier);
  const chunkId = chunkIdentifier === undefined ? null : requireIdentifier(chunkIdentifier);
  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    const extracts = await transaction.query<{ id: string; anchor: string; content: string }>(
      `SELECT chunk.id, chunk.source_anchor AS anchor, chunk.content
       FROM retrieval_chunks AS chunk JOIN evidence_versions AS evidence ON evidence.id = chunk.evidence_version_id
       WHERE evidence.id = $1 AND cliath_current_evidence_version(evidence.id) AND ($2::uuid IS NULL OR chunk.id = $2)
       ORDER BY length(split_part(chunk.source_anchor, ':', 2)), split_part(chunk.source_anchor, ':', 2),
         length(split_part(chunk.source_anchor, ':', 4)), split_part(chunk.source_anchor, ':', 4),
         length(split_part(chunk.source_anchor, ':', 6)), chunk.source_anchor, chunk.id`,
      [evidenceId, chunkId],
    );
    if (!extracts.rows.length) unavailableResource();
    return extracts.rows;
  }, projectId);
}

async function loadOriginal(database: Database, identity: VerifiedIdentity, projectId: string, evidenceId: string) {
  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    const originals = await transaction.query<EvidenceFile>(
      `SELECT ${evidenceProjection}, evidence.storage_bucket AS bucket, evidence.storage_object AS object,
         evidence.storage_generation AS generation, evidence.source_sha256 AS sha256
       FROM evidence_versions AS evidence JOIN project_evidence_uploads AS upload ON upload.id = evidence.id
       WHERE evidence.id = $1 AND cliath_current_evidence_version(evidence.id)`,
      [evidenceId],
    );
    return originals.rows[0] ?? unavailableResource();
  }, projectId);
}

export async function downloadProjectEvidence(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, evidenceIdentifier: string, storage: EvidenceStorage) {
  const projectId = requireIdentifier(projectIdentifier);
  const evidenceId = requireIdentifier(evidenceIdentifier);
  const original = await loadOriginal(database, identity, projectId, evidenceId);
  if (original.bucket !== storage.bucket) unavailableResource();

  const bytes = await storage.read(original.object, original.generation, original.byteSize);
  if (bytes.length !== original.byteSize || evidenceHash(bytes) !== original.sha256) {
    throw new ApplicationError(409, "evidence_object_mismatch", "The stored original did not pass its integrity check.");
  }

  // Recheck access and currentness after the storage read, before releasing bytes.
  await loadOriginal(database, identity, projectId, evidenceId);
  return { filename: original.title, bytes };
}

export async function withdrawProjectEvidence(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, evidenceIdentifier: string) {
  const projectId = requireIdentifier(projectIdentifier);
  const evidenceId = requireIdentifier(evidenceIdentifier);
  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    const result = await transaction.query<{ withdrawn: boolean }>(
      "SELECT cliath_withdraw_evidence($1) AS withdrawn", [evidenceId],
    );
    if (!result.rows[0]?.withdrawn) unavailableResource();
    return getEvidenceVersion(transaction, evidenceId);
  }, projectId);
}
