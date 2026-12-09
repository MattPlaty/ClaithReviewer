// These are assessment prompts, not a list of documents mandated by a standard.
export const assessmentStandards = [
  "ISO 41001", "ISO 19650-1", "ISO 19650-3", "ISO 19650-2",
  "BS 8536", "ISO 55001", "ISO/IEC 42001"
] as const;

export const baselineStandards = ["ISO 41001", "ISO 19650-1", "ISO 19650-3", "ISO 19650-2", "BS 8536"] as const;
export const defaultBaselineStandards = baselineStandards.slice(0, 3);

export const assessmentModes = ["baseline", "targeted", "discovery"] as const;
export const assessmentModeLabels = {
  baseline: "Baseline assessment",
  targeted: "Targeted document review",
  discovery: "Evidence discovery",
} as const;

export const assessmentAudienceLabels = {
  internal: "Internal consultant aid",
  "client-facing": "Client-facing draft",
  unknown: "Not yet confirmed",
} as const;

export const commonExpectations = [
  "Purpose, audience, organisational or asset boundary and exclusions",
  "Owner, version, date, approval status and review arrangements",
  "Accountable roles, usable instructions and links to related records",
  "Evidence of use, results, exceptions and follow-up where relevant"
] as const;

export const documentProfiles = [
  { id: "auto", label: "Identify each document type", expectations: [
    "Classify each file from its contents and intended use before choosing a checklist",
    "For a mixed pack, apply a separate profile and judgement to each document"
  ], corroboration: "Request the records needed to distinguish intent, implementation and effectiveness." },
  { id: "policy-strategy", label: "Policy or strategy", expectations: [
    "Direction, commitments, objectives and connection to organisational needs",
    "Responsibilities, resources, communication and review triggers"
  ], corroboration: "Approved objectives, communication records, decisions and management review outputs." },
  { id: "procedure-plan", label: "Procedure or delivery plan", expectations: [
    "Triggers, inputs, activities, responsibilities, outputs and acceptance criteria",
    "Escalation, exceptions, interfaces and retained records"
  ], corroboration: "Completed records, work orders, sampled outputs and evidence that exceptions were resolved." },
  { id: "information-requirements", label: "Information requirements or management plan", expectations: [
    "Decisions and purposes served by the information, recipients and accountable roles",
    "Information content, quality, delivery timing, validation and acceptance arrangements",
    "Exchange, access, revision and information maintenance arrangements"
  ], corroboration: "Actual exchanges, validation results, acceptance records and maintained asset information." },
  { id: "asset-record", label: "Asset register or maintenance record", expectations: [
    "Asset identity, scope, provenance, dates and accountable data owner",
    "Relevant attributes, condition, criticality, maintenance actions and exceptions",
    "Data quality checks and update arrangements"
  ], corroboration: "Sample asset checks, completed work orders, defect closure and performance trends." },
  { id: "handover", label: "Brief, handover or aftercare pack", expectations: [
    "Operational outcomes, user needs, responsibilities and acceptance criteria",
    "Deliverables, readiness checks, training, unresolved defects and acceptance",
    "Aftercare responsibilities, feedback and performance-in-use review"
  ], corroboration: "Accepted deliverables, training records, defect closure and operational feedback." },
  { id: "performance-report", label: "Performance or management review report", expectations: [
    "Period, scope, measures, targets, data sources and calculation limitations",
    "Trends, exceptions, decisions, actions, owners and follow-up"
  ], corroboration: "Underlying data, meeting decisions and evidence that resulting actions were completed." },
  { id: "audit-risk", label: "Audit, risk or corrective action record", expectations: [
    "Scope, assessment criteria, method, evidence and accountable reviewer",
    "Findings or risks, rationale, owners, actions, dates and closure criteria"
  ], corroboration: "Source samples, independent review and verified action effectiveness." },
  { id: "ai-governance", label: "AI governance or system record", expectations: [
    "AI use, purpose, boundaries, roles and affected people or decisions",
    "Data provenance, risk and impact review, oversight and escalation",
    "Monitoring, incidents, changes and supplier dependencies"
  ], corroboration: "System inventory, review decisions, monitoring records and evidence of human oversight." }
] as const;

export type AssessmentMode = typeof assessmentModes[number];
export type AssessmentStandard = typeof assessmentStandards[number];
export type AssessmentAudience = keyof typeof assessmentAudienceLabels;
export type DocumentProfile = typeof documentProfiles[number]["id"];

interface AssessmentScope {
  title: string;
  scope: string;
  audience: AssessmentAudience;
}

export type AssessmentBrief = AssessmentScope & (
  | { mode: "baseline"; standards: AssessmentStandard[] }
  | { mode: "targeted"; standards: AssessmentStandard[]; profile: DocumentProfile; purpose: string }
  | { mode: "discovery"; standards: []; profile: DocumentProfile; purpose: string }
);

export const maximumAssessmentSources = 25;
