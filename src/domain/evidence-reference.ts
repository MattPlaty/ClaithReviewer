export const evidenceReferenceTypes = [
  "Policy or procedure",
  "Maintenance record",
  "Inspection or audit",
  "Training record",
  "Asset information",
  "Other",
] as const;

export type EvidenceReferenceType = (typeof evidenceReferenceTypes)[number];

export interface EvidenceReference {
  id: string;
  title: string;
  evidenceType: EvidenceReferenceType;
  sourceReference: string;
  note: string;
}
