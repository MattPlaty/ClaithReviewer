import { fmStandardsGuide } from "../domain/fm-library.ts";
import { assessmentReviewLabels, candidateReviewLabels } from "../domain/assessment-review.ts";
import { guideFmQuestion, namedFmStandards } from "../domain/fm-guidance.ts";
import { assessmentFindingReference, maximumKnowledgeQueryLength } from "../domain/project-knowledge.ts";
import type { AssessmentKnowledge, FrameworkKnowledgeRequirement, KnowledgeFinding, KnowledgeMatch,
  LibraryKnowledge, ProjectKnowledge } from "../domain/project-knowledge.ts";
import type { ReportVersion } from "../domain/assessment-report.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError } from "./application-error.ts";
import type { Database, Queryable } from "./database.ts";
import { readAssessmentResult } from "./project-assessments.ts";
import type { QuestionLease } from "./project-questions.ts";
import { searchEvidenceInProject } from "./project-retrieval.ts";
import { readProject } from "./project-service.ts";
import { requireIdentifier, requireText } from "./validation.ts";

const commonWords = new Set(("a an and are as at be by can did do does for from had has have how i in is it me of on or our should " +
  "show tell that the their this to was we were what when where which who why will with would you your").split(" "));

function searchTerms(text: string): string[] {
  return [...new Set(searchTermsForRecord(text))]
    .filter((term) => term.length > 1 && !commonWords.has(term)).slice(0, 18);
}

export async function findQuestionKnowledge(transaction: Queryable, consultantId: string, projectId: string,
  question: string, lease: QuestionLease, assessmentId?: string) {
  const terms = searchTerms(question);
  if (!terms.length) return null;
  const library = await readLibrary(transaction, projectId, question, terms);
  const assessment = assessmentId
    ? await readAssessmentKnowledge(transaction, consultantId, projectId, assessmentId, question, terms, lease) : null;
  return { library, assessment };
}

function searchScore(terms: string[], heading: string, body: string): number {
  const headingWords = new Set(searchTermsForRecord(heading));
  const bodyWords = new Set(searchTermsForRecord(body));
  return terms.reduce((score, term) => score + (headingWords.has(term) ? 6 : bodyWords.has(term) ? 2 : 0), 0);
}

function searchTermsForRecord(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:[.-][0-9]+)*/g) ?? [];
}

function rankMatches<RecordType>(records: RecordType[], score: (record: RecordType) => number): RecordType[] {
  return records.map((record) => ({ record, score: score(record) }))
    .filter((match) => match.score > 0).sort((left, right) => right.score - left.score).map((match) => match.record);
}

async function readLibrary(transaction: Queryable, projectId: string, query: string, terms: string[]): Promise<LibraryKnowledge> {
  // The project retains the published framework it was assigned, even when a newer release exists.
  const framework = (await transaction.query<{ id: string; name: string; version: string }>(
    `SELECT framework.id, framework.name, framework.version FROM project_agents AS agent
     JOIN agent_template_releases AS template ON template.id = agent.template_release_id
     JOIN framework_releases AS framework ON framework.id = template.framework_release_id
     WHERE agent.project_id = $1 AND framework.published_at IS NOT NULL`, [projectId],
  )).rows[0];
  const requirements = framework ? (await transaction.query<FrameworkKnowledgeRequirement>(
    `SELECT requirement.id, requirement.title, requirement.rule_text AS "ruleText",
       requirement.source_record ->> 'starting_evidence' AS evidence,
       COALESCE(conditions.links, '[]'::jsonb) AS conditions
     FROM requirements AS requirement
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(jsonb_build_object('id', condition.id, 'relatedRequirementId', condition.related_requirement_id,
         'definition', condition.definition) ORDER BY condition.id) AS links
       FROM linked_condition_definitions AS condition
       WHERE condition.framework_release_id = requirement.framework_release_id AND condition.requirement_id = requirement.id
     ) AS conditions ON true
     WHERE requirement.framework_release_id = $1 ORDER BY requirement.ordinal`, [framework.id],
  )).rows : [];
  const namedStandards = namedFmStandards(query);
  let matchingStandards = fmStandardsGuide;
  if (namedStandards.length) matchingStandards = fmStandardsGuide.filter((guide) => namedStandards.includes(guide.id));
  else if (terms.length) matchingStandards = rankMatches(fmStandardsGuide, (guide) =>
    searchScore(terms, `${guide.id} ${guide.title}`, `${guide.summary} ${guide.evidence}`));
  return {
    scope: "library",
    guidance: guideFmQuestion(query, namedStandards, "library"),
    standards: matchingStandards,
    framework: framework ? { name: framework.name, version: framework.version } : null,
    requirements: terms.length ? rankMatches(requirements, (item) => searchScore(terms, `${item.id} ${item.title}`,
      [item.ruleText, item.evidence, ...item.conditions.map((condition) => condition.definition)].join(" "))) : requirements,
  };
}

function excerpt(text: string, terms: string[]): string {
  const compact = text.replace(/\s+/g, " ").trim();
  const firstMatch = compact.toLowerCase().search(new RegExp(`\\b(?:${terms.map((term) => term.replaceAll(".", "\\.")).join("|")})\\b`));
  const start = Math.max(0, firstMatch - 80);
  return `${start ? "…" : ""}${compact.slice(start, start + 480)}${compact.length > start + 480 ? "…" : ""}`;
}

async function readAssessmentKnowledge(transaction: Queryable, accountId: string, projectId: string,
  assessmentId: string, query: string, terms: string[], questionLease?: QuestionLease): Promise<AssessmentKnowledge> {
  const assessment = await readAssessmentResult(transaction, projectId, assessmentId, questionLease);
  const projectPath = `/projects/${projectId}`;
  const assessmentPath = `${projectPath}/assessments/${assessmentId}`;
  const findings: KnowledgeFinding[] = assessment.findings.map((finding, position) => ({
    id: finding.id, reference: assessmentFindingReference(position), title: finding.title,
    criterionReference: finding.criterionReference, standard: finding.reviewDetails?.standard ?? null,
    candidate: finding.reviewDetails?.candidate ?? false,
    href: `${assessmentPath}#finding-${finding.id}`, evidenceCurrent: finding.evidenceCurrent,
    review: finding.review && { name: finding.review.reviewerName, date: finding.review.reviewDate,
      decision: finding.review.decision },
    sources: finding.citations.flatMap((citation) => citation.title === null ? [] : [{
      label: `${citation.title} · ${citation.sourceAnchor}`, href: `${assessmentPath}#source-${finding.id}-${citation.chunkId}`,
    }]),
  }));

  // Only the newest report participates in search. Old revisions remain available through report history.
  const currentReport = questionLease ? "SELECT * FROM cliath_question_source_report($1, $2)"
    : `SELECT latest.id, latest.version, latest.status, latest.sections, latest.document_control AS "documentControl"
     FROM (
       SELECT id, version, status, sections, document_control, source_state FROM assessment_report_versions
       WHERE project_id = $1 AND assessment_id = $2 ORDER BY version DESC LIMIT 1
     ) AS latest WHERE latest.source_state = public.cliath_report_source_state($2)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(latest.source_state) AS finding
         WHERE finding ->> 'evidenceCurrent' <> 'true')`;
  const latestReport = (await transaction.query<Pick<ReportVersion, "id" | "version" | "status" | "sections" | "documentControl">>(
    currentReport, questionLease ? [questionLease.taskId, questionLease.leaseToken] : [projectId, assessmentId],
  )).rows[0];
  const reportHref = latestReport ? `${assessmentPath}/report?version=${latestReport.id}` : null;
  const report = latestReport && reportHref ? { label: `Report version ${latestReport.version} · ${latestReport.status}`, href: reportHref } : null;
  const result: AssessmentKnowledge = {
    scope: "assessment", assessment: { title: assessment.title, href: assessmentPath, standards: assessment.brief?.standards ?? [] },
    guidance: guideFmQuestion(query, namedFmStandards(query), "assessment"),
    findings, report, matches: [],
  };
  if (!terms.length) return result;

  const findingMatches = findings.map((finding, position) => {
    const storedFinding = assessment.findings[position];
    const decisions = finding.candidate ? candidateReviewLabels : assessmentReviewLabels;
    const metadata = finding.review ? [finding.review.name, finding.review.date, decisions[finding.review.decision]].join(" · ") : "Awaiting review";
    const narrative = finding.evidenceCurrent ? [storedFinding.interpretation, storedFinding.action, storedFinding.review?.note].join("\n")
      : "Cited evidence has changed or is unavailable. Open the finding to see its review history.";
    return { id: finding.id, reference: finding.reference, kind: "finding", title: `${finding.reference} · ${finding.title}`, href: finding.href,
      excerpt: narrative, metadata, sources: finding.sources,
      searchText: [finding.criterionReference, finding.standard, storedFinding.outcome, metadata,
        finding.review && "reviewer reviewed date decision", ...finding.sources.map((source) => source.label)].join(" "),
    } as const;
  });
  // The displayed ordinal is a stable position inside this assessment, not a cross-project identifier.
  const explicitReferences = terms.filter((term) => /^f-\d+$/.test(term)).map((term) =>
    assessmentFindingReference(Number(term.slice(2)) - 1));
  if (explicitReferences.length) {
    result.matches = findingMatches.filter((match) => explicitReferences.includes(match.reference))
      .map(({ searchText: _searchText, reference: _reference, ...match }) => ({ ...match, excerpt: excerpt(match.excerpt, terms) }));
    return result;
  }

  const reportMatches = latestReport && reportHref ? latestReport.sections.map((section, index) => ({
    id: `${latestReport.id}:${index}`, kind: "report" as const, title: section.title, href: `${reportHref}&section=${index + 1}#report-section`,
    excerpt: [section.body, ...section.findings.map((finding) => finding.title)].join(" "), metadata: report?.label,
    searchText: `report section ${index + 1} ${section.findings.map((finding) => finding.criterionReference).join(" ")}`,
  })) : [];
  const summary: KnowledgeMatch & { searchText: string } = {
    id: assessmentId, kind: "overview", title: assessment.title, href: assessmentPath,
    excerpt: [assessment.summary, assessment.brief?.scope, ...assessment.limitations].filter(Boolean).join(" "),
    searchText: `assessment overview scope ${result.assessment.standards.join(" ")}`,
  };
  const documentControl = latestReport && reportHref ? [{
    id: `${latestReport.id}:control`, kind: "report", title: "Report document control", href: `${reportHref}#document-control`,
    metadata: report?.label, excerpt: Object.values(latestReport.documentControl).join(" · "), searchText: "reviewer date approval",
  } as const] : [];
  const caseMatches = rankMatches([...findingMatches, ...reportMatches, summary, ...documentControl], (record) =>
    searchScore(terms, record.title, `${record.searchText} ${record.excerpt}`));

  const selectedSources = (await transaction.query<{ version_ids: string[] }>(
    `SELECT COALESCE(task.input -> 'evidenceVersionIds', '[]'::jsonb) AS version_ids
     FROM agent_tasks AS task JOIN project_assessments AS assessment ON assessment.task_id = task.id
     WHERE assessment.project_id = $1 AND assessment.id = $2`, [projectId, assessmentId],
  )).rows[0]?.version_ids ?? [];
  // The evidence candidates are the submitted versions only. Ranking cannot retrieve other project evidence.
  const evidence = selectedSources.length ? await searchEvidenceInProject(transaction, accountId, projectId,
    terms.map((term) => `"${term}"`).join(" OR "), { evidenceVersionIds: selectedSources, includeSourceMetadata: true }) : [];
  const evidenceMatches = evidence.slice(0, 8).map((source): KnowledgeMatch => ({
    id: source.id, kind: "evidence", title: `${source.title} · ${source.sourceAnchor}`, excerpt: source.content,
    href: `${projectPath}/evidence/${source.evidenceVersionId}?excerpt=${source.id}`,
  }));
  const topCaseMatches: KnowledgeMatch[] = caseMatches.slice(0, 12).map(({ searchText: _searchText, ...match }) => match);
  result.matches = [...topCaseMatches, ...evidenceMatches].map((match) => ({ ...match, excerpt: excerpt(match.excerpt, terms) }));
  return result;
}

export async function readProjectKnowledge(database: Database, identity: VerifiedIdentity, projectIdentifier: string,
  input: { scope: unknown; query?: unknown; assessmentId?: unknown }): Promise<ProjectKnowledge> {
  const projectId = requireIdentifier(projectIdentifier);
  if (input.scope !== "library" && input.scope !== "assessment") {
    throw new ApplicationError(400, "invalid_knowledge_scope", "Choose the standards library or a project assessment.");
  }
  const assessmentId = input.scope === "assessment" ? requireIdentifier(input.assessmentId) : null;
  const query = requireText(input.query ?? "", "Search", maximumKnowledgeQueryLength, true);
  const terms = searchTerms(query);
  if (query && !terms.length) throw new ApplicationError(400, "empty_knowledge_query", "Enter a subject or reference to search for.");

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    return assessmentId ? readAssessmentKnowledge(transaction, account.accountId, projectId, assessmentId, query, terms)
      : readLibrary(transaction, projectId, query, terms);
  }, projectId);
}
