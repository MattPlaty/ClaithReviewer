import type { Database } from "./database.ts";
import { evidenceHash } from "./evidence-content.ts";
import type { EvidenceExtract } from "./evidence-content.ts";
import type { EvidenceStorage } from "./evidence-storage.ts";

interface OriginalEvidence {
  bucket: string;
  object: string;
  generation: string;
  byteSize: number;
  sha256: string;
  mediaType: string;
}

interface CleanDocument {
  sourceSha256: string;
  byteSize: number;
  mediaType: string;
  scanPolicy: "cliath-clamav-v1";
  extractionVersion: "cliath-evidence-extractor/1";
  pdfPagesWithoutText: [];
  extracts: EvidenceExtract[];
}

type ParserOutcome = "quarantined" | "needs_ocr" | "unreadable" | "limit_exceeded" | "retry";
interface ParserFailure {
  status: ParserOutcome;
}

interface ParserSuccess {
  status: "ready";
  document: CleanDocument;
}

type DocumentResult = ParserFailure | ParserSuccess;
export type DocumentParser = (original: Uint8Array, mediaType: string) => Promise<unknown>;

const maximumExtractBytes = 1024 * 1024;

export function validateDocumentReply(reply: unknown, original: Pick<OriginalEvidence, "sha256" | "byteSize" | "mediaType">): DocumentResult {
  if (!reply || typeof reply !== "object" || !("status" in reply)) return { status: "retry" };
  const { status } = reply;
  if (status === "quarantined" || status === "needs_ocr" || status === "unreadable" || status === "limit_exceeded") {
    return { status };
  }
  if (status !== "ready" || !("document" in reply) || !reply.document || typeof reply.document !== "object") {
    return { status: "retry" };
  }

  const document = reply.document as Record<string, unknown>;
  if (document.sourceSha256 !== original.sha256 || document.byteSize !== original.byteSize ||
      document.mediaType !== original.mediaType || document.scanPolicy !== "cliath-clamav-v1" ||
      document.extractionVersion !== "cliath-evidence-extractor/1" ||
      !Array.isArray(document.pdfPagesWithoutText) || document.pdfPagesWithoutText.length !== 0 ||
      !Array.isArray(document.extracts) || document.extracts.length === 0 || document.extracts.length > 2000) {
    return { status: "retry" };
  }

  const extracts: EvidenceExtract[] = [];
  let byteCount = 0;
  for (const extract of document.extracts) {
    if (!extract || typeof extract.anchor !== "string" || extract.anchor.length > 50 ||
        typeof extract.content !== "string" || !extract.content.trim() || [...extract.content].length > 2000 ||
        extract.content.includes("\0") || !extract.content.isWellFormed()) {
      return { status: "retry" };
    }
    byteCount += Buffer.byteLength(extract.content, "utf8");
    if (byteCount > maximumExtractBytes) return { status: "retry" };
    extracts.push({ anchor: extract.anchor, content: extract.content });
  }

  return { status, document: {
    sourceSha256: original.sha256, byteSize: original.byteSize, mediaType: original.mediaType,
    scanPolicy: document.scanPolicy, extractionVersion: document.extractionVersion, pdfPagesWithoutText: [], extracts,
  } };
}

/** One leased original per execution. No caller supplies a project ID or object path. */
export async function processNextEvidence(database: Database, storage: Pick<EvidenceStorage, "bucket" | "read">,
  parseDocument: DocumentParser): Promise<string> {
  for (let skipped = 0; skipped < 16; skipped += 1) {
    const claim = await database.transaction(async (processingTransaction) => {
      await processingTransaction.query("SET LOCAL ROLE cliath_evidence_processor");
      const queued = await processingTransaction.query<OriginalEvidence & { leaseToken: string | null }>(
        "SELECT * FROM cliath_claim_evidence_processing()",
      );
      return queued.rows[0];
    });
    if (!claim) return "empty";
    if (!claim.leaseToken) continue;

    let outcome: ParserOutcome | "ready" | "integrity_mismatch" = "retry";
    let processedDocument: CleanDocument | undefined;
    if (claim.bucket === storage.bucket) {
      try {
        const bytes = await storage.read(claim.object, claim.generation, claim.byteSize);
        if (bytes.length !== claim.byteSize || evidenceHash(bytes) !== claim.sha256) {
          outcome = "integrity_mismatch";
        } else {
          const result = validateDocumentReply(await parseDocument(bytes, claim.mediaType), claim);
          outcome = result.status;
          if (result.status === "ready") processedDocument = result.document;
        }
      } catch {
        // The next lease retries an unavailable storage or parsing service.
      }
    }

    async function finish(status: string, recordedDocument?: CleanDocument) {
      return database.transaction(async (processingTransaction) => {
        await processingTransaction.query("SET LOCAL ROLE cliath_evidence_processor");
        const finished = await processingTransaction.query<{ outcome: string }>(
          "SELECT cliath_finish_evidence_processing($1, $2, $3::jsonb) AS outcome",
          [claim.leaseToken, status, recordedDocument ? JSON.stringify(recordedDocument) : null],
        );
        return finished.rows[0].outcome;
      });
    }

    try {
      return await finish(outcome, processedDocument);
    } catch (error) {
      if (error instanceof Error && error.message === "invalid_evidence_processing_result") return finish("retry");
      throw error;
    }
  }
  return "deferred";
}
