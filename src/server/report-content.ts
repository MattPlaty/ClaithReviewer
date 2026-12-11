import type { AssessmentDetail } from "../domain/assessment-review.ts";
import type { ReportCitation, ReportDocumentControl, ReportFinding, ReportSection } from "../domain/assessment-report.ts";

// The original FM Assurance report blueprint groups findings into these topics.
// The historical reference supplied structure only. Its client assertions stay out of this report.
const reportTopics: ReadonlyArray<readonly [string, RegExp]> = [
  ["Assessment criteria", /assessment criteria|guide adoption|standard adoption/i],
  ["Management systems", /context|scope|internal audit/i],
  ["Leadership - organisational structure", /roles|escalation|structure/i],
  ["Leadership - reporting hierarchy", /reporting hierarchy/i],
  ["Leadership - goals & objectives", /leadership|objectives/i],
  ["Performance indicators", /indicators|work-order data/i],
  ["Service levels", /service levels/i],
  ["Performance measurement", /performance review|measurement/i],
  ["Demand organisation drivers", /demand organisation/i],
  ["Organisation drivers", /organisation drivers/i],
  ["Service delivery & development", /service delivery/i],
  ["Personnel drivers & management", /competence|awareness/i],
  ["Policy, processes and procedures", /policy|procedure/i],
  ["Performance measurement reporting", /measurement reporting/i],
  ["Personnel performance", /personnel performance/i],
  ["Risk management", /risk|safety|legal/i],
  ["Financial management & reporting", /financial|cost/i],
  ["Resource planning", /resource planning/i],
  ["Document management", /document.control|document management/i],
  ["Asset management", /asset management/i],
  ["Maintenance management", /maintenance|work.order/i],
  ["Procurement", /procurement/i],
  ["Technology utilisation", /technology/i],
  ["Project management", /project management/i],
  ["Continuous improvement", /improvement|closure/i],
  ["Communication", /communication/i],
  ["Corporate social responsibility", /social responsibility/i],
];

export function reportOpeningSections(control: ReportDocumentControl): ReportSection[] {
  return [
    {
      title: "Introductions",
      body: `This facilities management review concerns ${control.organisation || "the organisation in the assessment"}. It records reviewed findings and proposed actions based on the supplied evidence.`,
      findings: [],
    },
    { title: "Objective", body: control.objective || "Agree the assessment objective before issue.", findings: [] },
    {
      title: "Scope",
      body: `${control.scope || "Agree the assessment scope before issue."}\n\nTopics without reviewed findings carry no conclusion.`,
      findings: [],
    },
  ];
}

export function buildReportSections(assessment: AssessmentDetail, control: ReportDocumentControl): ReportSection[] {
  const topics = reportTopics.map(([title]): ReportSection => ({
    title, body: "No current reviewed findings were recorded for this topic.", findings: [],
  }));
  const included: ReportFinding[] = [];
  const inventory = new Map<string, ReportCitation>();
  let rejected = 0;

  for (const finding of assessment.findings) {
    if (finding.review?.decision === "rejected") {
      rejected += 1;
      continue;
    }
    if (!finding.evidenceCurrent || !finding.review) continue;

    const matchedTopic = reportTopics.findIndex(([, pattern]) => pattern.test(finding.title));
    const topicIndex = matchedTopic === -1 ? 1 : matchedTopic;
    const topic = topics[topicIndex];
    const citations = finding.citations.flatMap((citation) => {
      if (citation.title === null) return [];
      const source: ReportCitation = {
        findingId: finding.id, chunkId: citation.chunkId, evidenceVersionId: citation.evidenceVersionId,
        title: citation.title, sourceAnchor: citation.sourceAnchor,
      };
      inventory.set(source.chunkId, source);
      return [source];
    });
    const reportFinding: ReportFinding = {
      id: finding.id, criterionReference: finding.criterionReference,
      title: finding.reviewDetails?.candidate ? `Candidate for review: ${finding.title}` : finding.title,
      outcome: finding.outcome,
      interpretation: finding.review.decision === "accepted-with-amendment" ? finding.review.note : finding.interpretation,
      action: finding.action, review: finding.review.decision, citations,
      priority: finding.review.priority ?? undefined,
      recommendationNumber: `${topicIndex + 1}.${topic.findings.length + 1}`,
    };
    topic.body = assessment.mode === "discovery" ? "Candidate evidence uses for a later scoped review."
      : "Reviewed findings, recommendations and supporting evidence.";
    topic.findings.push(reportFinding);
    included.push(reportFinding);
  }

  const outstanding = assessment.findings.length - included.length - rejected;
  return [
    ...reportOpeningSections(control),
    {
      title: "Executive summary",
      body: [
        `${included.length} reviewed finding(s) are included. ${rejected} rejected finding(s) are excluded. ${outstanding} finding(s) need a decision or current evidence.`,
        ...included.map((finding) => `${finding.criterionReference} · ${finding.title}: ${finding.interpretation}`),
      ].join("\n\n"),
      findings: [],
    },
    ...topics,
    {
      title: "Evidence register and limitations",
      body: "The evidence register records the source versions and locations cited by the included findings. The review reflects the assessment scope and supplied evidence.",
      findings: [], inventory: [...inventory.values()],
    },
  ];
}
