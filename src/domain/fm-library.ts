// Consultant guidance adapted from the generic FM Assurance library. Keep
// licence-controlled standards and all client material outside this catalogue.
export const fmStandardsGuide = [
  {
    id: "ISO 41001",
    title: "Facility management systems",
    summary: "Start with the FM service boundary, interested parties and objectives. Trace how the team controls delivery, measures performance and acts on what it finds.",
    evidence: "Service scope, accountability and responsibilities, service measures, management review and records of completed improvements.",
    sourceUrl: "https://www.iso.org/standard/68021.html",
    related: ["ISO 19650", "BS 8536", "ISO 55001"],
  },
  {
    id: "ISO 19650",
    title: "Information management for built assets",
    summary: "Connect the information that operations needs with how that information is specified, delivered, checked and maintained. Part 1 covers concepts, Part 2 covers delivery and Part 3 covers the operational phase.",
    evidence: "Information requirements, ownership and approval records, accepted deliverables and examples of updated asset information in use.",
    sourceUrl: "https://www.iso.org/sectors/building-construction",
    related: ["ISO 41001", "BS 8536"],
  },
  {
    id: "BS 8536",
    title: "Operability and handover",
    summary: "Check how operational needs inform design and delivery, how operators take part, and how the project follows up handover actions and performance in use.",
    evidence: "Operational brief, operator review and decisions, handover acceptance records and assigned follow-up actions.",
    sourceUrl: "https://knowledge.bsigroup.com/products/design-manufacture-and-construction-for-operability-code-of-practice",
    related: ["ISO 19650", "ISO 41001"],
  },
  {
    id: "ISO 55001",
    title: "Asset management systems",
    summary: "Connect asset management objectives with lifecycle decisions about performance, risk and value. Look for evidence of decisions in practice and how their outcomes were monitored.",
    evidence: "Asset objectives and plans, risk-based lifecycle decisions, delivery records and asset performance reviews.",
    sourceUrl: "https://www.iso.org/standard/83054.html",
    related: ["ISO 41001"],
  },
  {
    id: "ISO/IEC 42001",
    title: "AI management systems",
    summary: "Use this lens where AI is in scope. Identify its purpose, controls, oversight and potential impacts, then check how the organisation monitors its use.",
    evidence: "AI inventory and intended use, accountable owners, impact and risk assessments, review and monitoring records.",
    sourceUrl: "https://www.iso.org/standard/81230.html",
    related: ["ISO 41001"],
  },
] satisfies FmStandardGuide[];

export interface FmStandardGuide {
  id: string;
  title: string;
  summary: string;
  evidence: string;
  sourceUrl: string;
  related: string[];
}
