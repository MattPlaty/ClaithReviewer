import { fmStandardsGuide } from "./fm-library.ts";

export interface FmGuidanceAnswer {
  title: string;
  summary: string;
  checks: string[];
  sources: { label: string; href: string }[];
  requiresAssessment: boolean;
}

interface FmGuidanceTopic {
  title: string;
  summary: string;
  checks: string[];
  terms: string[];
  standards: string[];
  source?: { label: string; href: string };
}

// Adapt the original FM question library's topics into consultant
// checks. The guidance never draws a conclusion about a particular client.
const assessmentTopic: FmGuidanceTopic = {
  title: "Plan an evidence-backed gap assessment",
  summary: "Set the scope, audience and applicable criteria before making a finding. Check what the evidence shows about how the control was designed, whether people used it and whether it worked.",
  checks: ["Record the applicable edition, the assessment boundary and the responsible reviewer.",
    "Record an exact evidence reference and explain any missing or contradictory evidence.",
    "Assign an action owner and decide what would verify closure. Record the reviewer's decision before issue."],
  terms: ["gap assessment", "gap analysis", "internal audit", "evidence pack", "nonconformity", "non conformity", "remediation", "rectification", "conformity", "compliance"],
  standards: ["ISO 41001"],
};

const guidanceTopics: FmGuidanceTopic[] = [
  assessmentTopic,
  {
    title: "Control access and document changes",
    summary: "Decide who can create, review, approve and issue each kind of FM information. A document register helps people identify the current version and trace its approval.",
    checks: ["Pick a recently revised record and trace the owner, change, approval and release date.",
      "Check who can see the record after a role or contract changes."],
    terms: ["information protection", "access control", "document control", "audit trail", "version control", "user access", "controlled information", "information security"],
    standards: ["ISO 19650", "ISO 41001"],
  },
  {
    title: "Check whether corrective action worked",
    summary: "Follow an issue from the performance result through the management decision to the completed change. Test the result at an agreed follow-up date.",
    checks: ["Trace the issue back to a service objective and the underlying performance records.",
      "Record its cause, owner and due date. Ask for evidence of improved performance after the action."],
    terms: ["continual improvement", "continuous improvement", "kpi", "performance evaluation", "corrective action", "management review", "lessons learned", "improvement plan"],
    standards: ["ISO 41001"],
  },
  {
    title: "Review NHS estates assurance evidence",
    summary: "For NHS England estates work, use the Premises Assurance Model alongside the applicable FM criteria. Connect evidence of controls and service results to the estate risks under review.",
    checks: ["Identify the premises assurance question and the service or asset it concerns.",
      "Trace the supporting records to the responsible teams and the assurance report used by the organisation.",
      "Record the FM findings and the separate assurance obligations that still need checking."],
    terms: ["nhs", "healthcare estate", "hospital estate", "premises assurance", "patient safety", "estates and facilities"],
    standards: ["ISO 41001", "ISO 19650"],
    source: { label: "NHS England Premises Assurance Model", href: "https://www.england.nhs.uk/publication/nhs-premises-assurance-model/" },
  },
  {
    title: "Sample a maintenance control",
    summary: "Choose the asset, work type and service risk first. Trace the planned work through delivery and verification, including any missed activity or change to the plan.",
    checks: ["Confirm who owns the work and which documents set its frequency and completion criteria.",
      "Sample an issued work order, its completion record, any test result and the decision to close it."],
    terms: ["work order", "maintenance", "planned preventive maintenance", "ppm", "reactive maintenance", "cafm", "iwms", "contractor", "service level", "building operation"],
    standards: ["ISO 41001", "ISO 55001"],
  },
  {
    title: "Check how asset information is accepted",
    summary: "Work back from an operational decision to the information it needs. Identify who hands over that information, who checks it and what happens after it changes.",
    checks: ["Trace one asset data field from its stated requirement to the accepted record used by operations.",
      "Ask for a record of rejection, correction or a later update to see how the process works in use."],
    terms: ["bim", "common data environment", "cde", "information requirement", "asset information model", "project information model", "asset information"],
    standards: ["ISO 19650"],
  },
  {
    title: "Follow handover into operation",
    summary: "Check that delivery addresses the operating team's needs. Trace a handover decision through acceptance, defect resolution and performance in use.",
    checks: ["Look for the operator's requirements and evidence that operators reviewed the proposed delivery.",
      "Match an acceptance record and outstanding actions to what happened after occupation."],
    terms: ["soft landings", "briefing", "handover", "aftercare", "operational performance brief"],
    standards: ["BS 8536", "ISO 19650"],
  },
  {
    title: "Trace an asset lifecycle decision",
    summary: "Take one asset decision and check how it balances performance, risk and value over the asset's intended life.",
    checks: ["Trace the decision to an asset objective and the evidence used to assess alternatives.",
      "Check who approved it, how it was delivered and what evidence will show whether its expected value was achieved."],
    terms: ["asset management", "samp", "asset criticality", "asset value", "lifecycle decision"],
    standards: ["ISO 55001"],
  },
  {
    title: "Review AI use within the FM process",
    summary: "Identify the AI system, what it is allowed to do and who is accountable for its use. Check how people catch errors and what happens when the output is challenged.",
    checks: ["Record the system's intended use, its effect on the work and the person who can stop or override it.",
      "Ask for a risk or impact review, a human review record and evidence of monitoring in operation."],
    terms: ["artificial intelligence", "ai management", "ai governance", "ai risk", "ai impact", "ai oversight"],
    standards: ["ISO/IEC 42001"],
  },
  {
    title: "Trace the FM service objectives",
    summary: "Start with the FM service boundary and the outcomes expected by the organisation. Follow one objective through delivery and the way performance is reviewed.",
    checks: ["Match the service scope and stakeholder needs to a named accountable role.",
      "Ask for a delivery record, a measure of effectiveness and a decision from a review."],
    terms: ["fm policy", "fm objectives", "facility management system", "fm management system", "interested parties"],
    standards: ["ISO 41001"],
  },
];

const integrationTopic: FmGuidanceTopic = {
  title: "Use the standards together",
  summary: "Start from one FM outcome. Use the management system lens to ask who is accountable and how performance is checked. Use the relevant information, handover, asset or AI lens to test the controls that support that outcome.",
  checks: ["Use a common evidence item where appropriate. Record the criterion and conclusion for each standard individually.",
    "Use the publisher records to confirm the editions and scope before fixing the assessment criteria."],
  terms: ["work together", "combine standards", "all standards", "interconnect", "overlap", "integrated management"],
  standards: ["ISO 41001", "ISO 19650", "BS 8536", "ISO 55001", "ISO/IEC 42001"],
};

const clientConclusion = /\b(?:are we compliant|do we comply|does (?:this|my|our)\b.*\b(?:comply|conform|meet)|(?:can|could) (?:we|you) (?:certify|pass|approve)|(?:is|are) (?:our|my|this)\b.*\b(?:compliant|in conformity)|proof of conformity)\b/;

export function namedFmStandards(question: string): string[] {
  const standardNumbers = new Set(question.toUpperCase().match(/(?<!\d)(?:41001|19650|8536|55001|42001)(?!\d)/g) ?? []);
  return fmStandardsGuide.filter((standard) => standardNumbers.has(standard.id.match(/\d+/)?.[0] ?? "")).map((standard) => standard.id);
}

function phraseScore(question: string, terms: string[]) {
  return terms.reduce((score, term) => score + (question.includes(` ${term} `) ? term.split(" ").length : 0), 0);
}

export function guideFmQuestion(question: string, standards: string[], scope: "library" | "assessment"): FmGuidanceAnswer | null {
  if (!question) return null;
  const normalised = ` ${question.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const asksForConclusion = clientConclusion.test(normalised);
  const ranked = guidanceTopics.map((topic) => ({ topic, score: phraseScore(normalised, topic.terms) }))
    .sort((left, right) => right.score - left.score);
  let topic = ranked[0].score > 0 ? ranked[0].topic : null;
  if (standards.length > 1 || phraseScore(normalised, integrationTopic.terms)) topic = integrationTopic;
  if (asksForConclusion) topic = assessmentTopic;
  const named = fmStandardsGuide.find((standard) => standard.id === standards[0]);

  if (!topic && (!named || !/\b(?:how|what|why|which|when|where|does|should|can)\b/.test(normalised))) return null;

  const topicStandards = topic === integrationTopic && standards.length ? [] : topic?.standards ?? [];
  const relevantStandards = [...new Set([...standards, ...topicStandards])];
  const sources = relevantStandards.flatMap((id) => fmStandardsGuide.filter((standard) => standard.id === id)
    .map((standard) => ({ label: `${standard.id} publisher record`, href: standard.sourceUrl })));
  if (topic?.source) sources.unshift(topic.source);
  if (/\b19650\s*-\s*3\b/.test(question)) {
    sources.unshift({ label: "ISO 19650-3 publisher record", href: "https://www.iso.org/standard/19650-3" });
  }
  if (asksForConclusion) return {
    title: "A conformity conclusion needs reviewed evidence",
    summary: scope === "assessment"
      ? "Use the matched case records to check scope, applicable criteria, current evidence and the reviewer's recorded conclusions."
      : "Open an assessment with the applicable criteria, current evidence and a named reviewer before making a conformity conclusion.",
    checks: assessmentTopic.checks, sources, requiresAssessment: true,
  };
  return {
    title: topic?.title ?? `${named?.id} in practice`, summary: topic?.summary ?? named?.summary ?? "",
    checks: topic?.checks ?? (named ? [named.evidence] : []), sources, requiresAssessment: false,
  };
}
