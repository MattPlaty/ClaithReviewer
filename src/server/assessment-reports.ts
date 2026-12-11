import { randomUUID } from "node:crypto";
import { reportFieldLabels, reportFields } from "../domain/assessment-report.ts";
import type {
  AssessmentReport, ReportDocumentControl, ReportSection, ReportVersion, ReportVersionSummary,
} from "../domain/assessment-report.ts";
import type { AssessmentDetail } from "../domain/assessment-review.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError, unavailableResource } from "./application-error.ts";
import type { Database, Queryable } from "./database.ts";
import { readAssessmentResult } from "./project-assessments.ts";
import { buildReportSections, reportOpeningSections } from "./report-content.ts";
import { isCalendarDate, requireIdentifier, requireText } from "./validation.ts";

interface ReportSourceFinding {
  findingId: string;
  reviewRevision: number;
  evidenceCurrent: boolean;
}

interface StoredReport extends ReportVersion {
  sourceState: ReportSourceFinding[];
}

interface ReportProject {
  state: string;
  consultantId: string;
  consultantName: string;
  clientName: string;
  scope: string;
}

type ReportChange =
  | { kind: "draft" }
  | { kind: "section"; index: unknown; body: unknown }
  | { kind: "document-control"; fields: unknown }
  | { kind: "issue"; confirmIssue: unknown };

const reportProjection = `id, assessment_id AS "assessmentId", version, status, title,
  to_json(created_at) AS "createdAt", document_control AS "documentControl", source_state AS "sourceState",
  sections, issued_by AS "issuedBy"`;

function sourceState(assessment: AssessmentDetail): ReportSourceFinding[] {
  return assessment.findings.map((finding) => ({
    findingId: finding.id,
    reviewRevision: finding.review?.revision ?? 0,
    evidenceCurrent: finding.evidenceCurrent,
  }));
}

function unchangedSource(saved: ReportSourceFinding[], current: ReportSourceFinding[]): boolean {
  return saved.length === current.length && saved.every((finding, index) =>
    finding.findingId === current[index].findingId && finding.reviewRevision === current[index].reviewRevision &&
    finding.evidenceCurrent === current[index].evidenceCurrent);
}

function documentControlDefaults(assessment: AssessmentDetail, project: ReportProject): ReportDocumentControl {
  const reviews = assessment.findings.flatMap((finding) => finding.review ? [finding.review] : []);
  const reviewer = reviews[0]?.reviewerName ?? "";
  const oneReviewer = reviews.every((review) => review.reviewerName === reviewer);
  const lastReviewDate = reviews.map((review) => review.reviewDate).sort().at(-1);
  return {
    reference: `FM-${assessment.id.slice(0, 8).toUpperCase()}`, organisation: project.clientName,
    preparedBy: project.consultantName, reviewedBy: oneReviewer ? reviewer : "",
    reviewDate: lastReviewDate ?? "", reportDate: new Date().toISOString().slice(0, 10), approvedBy: "", qaBy: "",
    objective: assessment.brief && assessment.brief.mode !== "baseline" ? assessment.brief.purpose
      : "Review the supplied facilities management evidence and agree the recommended actions.",
    scope: assessment.brief?.scope ?? project.scope,
  };
}

function updateDocumentControl(input: unknown, previous: ReportDocumentControl): ReportDocumentControl {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApplicationError(400, "report_control_invalid", "Provide the report's document control fields.");
  }
  const fields = input as Record<string, unknown>;
  const next = { ...previous };
  for (const field of Object.keys(fields)) {
    if (!Object.hasOwn(reportFieldLabels, field)) {
      throw new ApplicationError(400, "report_control_invalid", "A document control field is unsupported.");
    }
  }
  for (const field of reportFields) {
    if (!Object.hasOwn(fields, field)) continue;
    const value = requireText(fields[field], reportFieldLabels[field], field === "objective" || field === "scope" ? 8000 : 200, true);
    if ((field === "reviewDate" || field === "reportDate") && value && !isCalendarDate(value)) {
      throw new ApplicationError(400, "report_date_invalid", `Enter a valid ${reportFieldLabels[field].toLowerCase()}.`);
    }
    next[field] = value;
  }
  return next;
}

function issueBlockers(assessment: AssessmentDetail, report: StoredReport | null, project: ReportProject,
  currentSource: ReportSourceFinding[]): string[] {
  const blockers: string[] = [];
  if (!report) return ["Create the draft before issuing a report."];
  if (report.status === "issued") return ["Create a new draft to issue another report version."];
  if (project.state !== "open") blockers.push("Reopen the project before issuing a report.");
  if (assessment.mode === "discovery") blockers.push("Verify discovery candidates in a scoped assessment before issuing a report.");
  else if (!assessment.officialUseEligible) blockers.push("This assessment is available for draft use only.");
  if (!assessment.findings.length) blockers.push("No assessment findings are available.");
  if (assessment.findings.some((finding) => !finding.evidenceCurrent)) blockers.push("Reassess the findings with current evidence.");
  if (assessment.findings.some((finding) => !finding.review ||
    /^(?:unassigned|not supplied)$/i.test(finding.review.reviewerName))) {
    blockers.push("Save a named and dated decision for every finding.");
  }
  if (!unchangedSource(report.sourceState, currentSource)) blockers.push("Create a fresh draft from the current assessment and review.");
  for (const field of reportFields) {
    if (!report.documentControl[field] ||
      /^(?:unassigned|organisation not supplied|not supplied)$/i.test(report.documentControl[field])) {
      blockers.push(`Complete document control: ${reportFieldLabels[field]}.`);
    }
  }
  if (report.documentControl.approvedBy && report.documentControl.approvedBy !== project.consultantName) {
    blockers.push("Enter your signed-in name as the issue approver.");
  }
  return blockers;
}

async function readReportProject(transaction: Queryable, projectId: string, lock = false): Promise<ReportProject> {
  const projects = await transaction.query<ReportProject>(
    `SELECT project.state, project.consultant_id AS "consultantId", account.display_name AS "consultantName",
       workspace.client_name AS "clientName", project.scope_description AS scope
     FROM projects AS project JOIN user_accounts AS account ON account.id = project.consultant_id
     JOIN client_workspaces AS workspace ON workspace.id = project.client_workspace_id
     WHERE project.id = $1 ${lock ? "FOR UPDATE OF project" : ""}`,
    [projectId],
  );
  return projects.rows[0] ?? unavailableResource();
}

async function readStoredReport(transaction: Queryable, assessmentId: string, reportId: string | null = null) {
  const reports = await transaction.query<StoredReport>(
    `SELECT ${reportProjection}
     FROM assessment_report_versions WHERE assessment_id = $1 AND ($2::uuid IS NULL OR id = $2)
     ORDER BY version DESC LIMIT 1`,
    [assessmentId, reportId],
  );
  return reports.rows[0] ?? null;
}

export async function getAssessmentReport(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, assessmentIdentifier: string, reportIdentifier?: string): Promise<AssessmentReport> {
  const projectId = requireIdentifier(projectIdentifier);
  const assessmentId = requireIdentifier(assessmentIdentifier);
  const reportId = reportIdentifier === undefined ? null : requireIdentifier(reportIdentifier);

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    const project = await readReportProject(transaction, projectId);
    const assessment = await readAssessmentResult(transaction, projectId, assessmentId);
    const versionResult = await transaction.query<ReportVersionSummary>(
      `SELECT id, version, status, to_json(created_at) AS "createdAt"
       FROM assessment_report_versions WHERE assessment_id = $1 ORDER BY version DESC`,
      [assessmentId],
    );
    const report = await readStoredReport(transaction, assessmentId, reportId);
    if (reportId && !report) unavailableResource();
    const currentSource = sourceState(assessment);
    return {
      report: report && publicReportVersion(report),
      versions: versionResult.rows,
      latestVersion: versionResult.rows[0]?.version ?? 0,
      stale: Boolean(report && !unchangedSource(report.sourceState, currentSource)),
      issueBlockers: issueBlockers(assessment, report, project, currentSource),
    };
  }, projectId);
}

export async function readReportDownload(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, assessmentIdentifier: string, reportIdentifier: string): Promise<ReportVersion> {
  const projectId = requireIdentifier(projectIdentifier);
  const assessmentId = requireIdentifier(assessmentIdentifier);
  const reportId = requireIdentifier(reportIdentifier);

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readReportProject(transaction, projectId);
    const assessment = await readAssessmentResult(transaction, projectId, assessmentId);
    const report = await readStoredReport(transaction, assessmentId, reportId) ?? unavailableResource();
    if (report.status === "draft" && !unchangedSource(report.sourceState, sourceState(assessment))) {
      throw new ApplicationError(409, "report_source_changed", "Create a fresh draft before downloading this report.");
    }
    return publicReportVersion(report);
  }, projectId);
}

function publicReportVersion(report: StoredReport): ReportVersion {
  const { sourceState: _sourceState, ...version } = report;
  return version;
}

export async function changeAssessmentReport(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, assessmentIdentifier: string, previousVersion: unknown, change: ReportChange) {
  const projectId = requireIdentifier(projectIdentifier);
  const assessmentId = requireIdentifier(assessmentIdentifier);
  if (typeof previousVersion !== "number" || !Number.isSafeInteger(previousVersion) ||
    previousVersion < 0 || previousVersion >= 2147483647) {
    throw new ApplicationError(400, "invalid_report_version", "Reload the report before saving.");
  }

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    // Reviews already hold a shared project lock. Serialize report writes
    // with those decisions and with other writers of the same project.
    const project = await readReportProject(transaction, projectId, true);
    if (project.state !== "open") {
      throw new ApplicationError(409, "project_not_open", "Reopen the project before changing its report.");
    }
    const assessment = await readAssessmentResult(transaction, projectId, assessmentId);
    const currentSource = sourceState(assessment);
    const previous = await readStoredReport(transaction, assessmentId);
    if ((previous?.version ?? 0) !== previousVersion) {
      throw new ApplicationError(409, "stale_report_version", "A new report version was saved. Reload before continuing.");
    }

    let control = previous?.documentControl ?? documentControlDefaults(assessment, project);
    let sections: ReportSection[];
    let status: ReportVersion["status"] = "draft";
    let issuedBy: string | null = null;
    const sourceUnchanged = previous && unchangedSource(previous.sourceState, currentSource);

    if (change.kind === "draft") {
      if (previous) control = { ...control, approvedBy: "" };
      sections = sourceUnchanged ? previous.sections : buildReportSections(assessment, control);
    } else {
      if (!previous || previous.status !== "draft") {
        throw new ApplicationError(409, "draft_required", "Create a draft before editing or issuing a report.");
      }
      if (!sourceUnchanged) {
        throw new ApplicationError(409, "report_source_changed", "Create a fresh draft from the current review.");
      }
      sections = previous.sections;

      if (change.kind === "section") {
        const sectionIndex = change.index;
        if (typeof sectionIndex !== "number" || !Number.isInteger(sectionIndex) || !sections[sectionIndex]) {
          throw new ApplicationError(400, "report_section_unavailable", "Choose a section in this report.");
        }
        const body = requireText(change.body, "Section narrative", 12000, true);
        sections = sections.map((section, index) => index === sectionIndex ? { ...section, body } : section);
      } else if (change.kind === "document-control") {
        control = updateDocumentControl(change.fields, control);
        const oldOpening = reportOpeningSections(previous.documentControl);
        const newOpening = reportOpeningSections(control);
        sections = sections.map((section, index) => section.body === oldOpening[index]?.body ? newOpening[index] : section);
      } else {
        if (change.confirmIssue !== true) {
          throw new ApplicationError(400, "report_issue_confirmation_required", "Confirm official issue before continuing.");
        }
        const blockers = issueBlockers(assessment, previous, project, currentSource);
        if (blockers.length) throw new ApplicationError(409, "report_issue_blocked", blockers.join(" "));
        status = "issued";
        issuedBy = project.consultantName;
      }
    }

    const sectionsJson = JSON.stringify(sections);
    if (Buffer.byteLength(sectionsJson, "utf8") > 2_000_000) {
      throw new ApplicationError(413, "report_too_large", "This report exceeds the saved version size limit.");
    }
    const reportResult = await transaction.query<StoredReport>(
      `INSERT INTO assessment_report_versions (id, consultant_id, project_id, assessment_id, version,
         status, title, document_control, source_state, sections, issued_by)
       SELECT $1, $2, $3, $4, $5, $6, 'Cliath Guide Review Report', $7::jsonb, $8::jsonb, $9::jsonb, $10
       WHERE public.cliath_report_source_state($4) = $8::jsonb
       RETURNING ${reportProjection}`,
      [randomUUID(), project.consultantId, projectId, assessmentId, previousVersion + 1,
        status, JSON.stringify(control), JSON.stringify(currentSource), sectionsJson, issuedBy],
    );
    const report = reportResult.rows[0];
    if (!report) throw new ApplicationError(409, "report_source_changed", "The assessment or its evidence changed. Reload the report.");
    return publicReportVersion(report);
  }, projectId);
}
