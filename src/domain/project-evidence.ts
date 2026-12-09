export type EvidenceVersionState = "unscanned" | "extracting" | "ready" | "quarantined" | "failed" | "withdrawn";
export type EvidenceProcessingOutcome = "ready" | "quarantined" | "integrity_mismatch" | "needs_ocr" |
  "unreadable" | "limit_exceeded" | "unavailable" | "discarded";

export interface ProjectEvidenceVersion {
  id: string;
  documentId: string;
  version: number;
  title: string;
  mediaType: string;
  byteSize: number;
  state: EvidenceVersionState;
  processingOutcome?: EvidenceProcessingOutcome | null;
  latest: boolean;
  createdAt: string;
}

export const acceptedEvidenceExtensions = ".txt,.md,.markdown,.csv,.pdf,.docx,.xlsx";
export const maximumEvidenceBytes = 8 * 1024 * 1024;
export const maximumTextEvidenceBytes = 512 * 1024;
