"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { evidenceReferenceTypes } from "../domain/evidence-reference.ts";
import type { EvidenceReference } from "../domain/evidence-reference.ts";
import type { AssessmentDetail, AssessmentFinding, AssessmentReview, ReviewPriority } from "../domain/assessment-review.ts";
import { assessmentReviewLabels, candidateReviewLabels, reviewPriorities, reviewPriorityLabels } from "../domain/assessment-review.ts";
import { assessmentFindingReference } from "../domain/project-knowledge.ts";
import { assessmentModeLabels } from "../domain/assessment-catalogue.ts";
import type { BrowserUser } from "./browser-identity.ts";
import { WorkspaceRequestError, workspaceApi } from "./workspace-api.ts";
import type { AccountRole, ProjectDetail, ProjectRecord, WorkspaceApi, WorkspaceRecord } from "./workspace-api.ts";

import { Panel, RequestStatus, useMutation, useNavigatedAnchor, useRemote } from "./workspace-controls.tsx";
import { AssessmentReportView } from "./assessment-report-view.tsx";
import { ProjectEvidenceExcerpt, ProjectEvidenceFiles } from "./project-evidence-view.tsx";
import { AssessmentWorkspace } from "./assessment-intake-view.tsx";
import { ProjectKnowledgeView } from "./project-knowledge-view.tsx";
import { ProjectUsageView } from "./project-usage-view.tsx";
import { ProjectWorkbench } from "./project-workbench.tsx";
import { AssessmentDirectory } from "./assessment-directory.tsx";
import { ConsultantWorkbench } from "./consultant-workbench.tsx";
import type { WorkbenchSection } from "./consultant-workbench.tsx";

const WorkspaceSession = createContext<{ request: WorkspaceApi; role: AccountRole } | null>(null);

function useWorkspaceSession() {
  const session = useContext(WorkspaceSession);
  if (!session) throw new Error("A signed-in workspace session is required.");
  return session;
}

export function SignedInWorkspace({ user, role, children, onSignOut, signOutPending, signOutError }: {
  user: BrowserUser;
  role: AccountRole;
  children: ReactNode;
  onSignOut: () => void;
  signOutPending: boolean;
  signOutError: string;
}) {
  const session = useMemo(() => ({ request: workspaceApi(user), role }), [user, role]);

  return (
    <>
      <a className="skip-link" href="#main">Skip to workspace</a>
      <header className="app-header">
        <Link href="/" className="wordmark home-link"><span className="brand-mark" aria-hidden="true">C</span> Cliath</Link>
        <div className="account-controls"><span>{user.email}</span>
          <button className="button inverse" disabled={signOutPending} onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      <main id="main" className="main-workspace" tabIndex={-1}>
        {signOutError && <p className="notice error" role="alert">{signOutError}</p>}
        <WorkspaceSession.Provider value={session}>{children}</WorkspaceSession.Provider>
      </main>
    </>
  );
}

function UnavailablePage() {
  return <div className="project-page">
    <Link className="back-link" href="/">Return to Cliath</Link>
    <h1>This page is unavailable</h1>
  </div>;
}

export function WorkspaceOverview({ workspaceId }: { workspaceId?: string }) {
  const { request, role } = useWorkspaceSession();
  if (role === "administrator") {
    return workspaceId === undefined ? <Administration request={request} /> : <UnavailablePage />;
  }

  return <ConsultantWorkspace request={request} workspaceId={workspaceId?.toLowerCase()} />;
}

function ConsultantWorkspace({ request, workspaceId }: { request: WorkspaceApi; workspaceId?: string }) {
  const router = useRouter();
  const workspaces = useRemote<{ workspaces: WorkspaceRecord[] }>(request, "workspaces");
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const mutation = useMutation();
  const selected = workspaces.data?.workspaces.find((workspace) => workspace.id === workspaceId);

  async function createWorkspace(fields: FormData) {
    const workspace = await request<WorkspaceRecord>("workspaces", {
      method: "POST",
      body: { clientName: fields.get("clientName"), description: fields.get("description") },
    });
    setAddingWorkspace(false);
    workspaces.reload();
    router.push(`/workspaces/${encodeURIComponent(workspace.id)}`);
  }

  return (
    <>
      <div className="workspace-heading"><div><p className="eyebrow">Consultant workspace</p><h1>Client projects</h1></div>
        <button className="button primary" aria-expanded={addingWorkspace} onClick={() => setAddingWorkspace(!addingWorkspace)}>
          {addingWorkspace ? "Cancel" : "New client workspace"}
        </button>
      </div>
      {addingWorkspace && <Panel title="New client workspace">
        <form className="form-stack compact" onSubmit={(event) => mutation.submit(event, createWorkspace)}>
          <label>Client name <input name="clientName" maxLength={200} autoFocus required /></label>
          <label>Description (optional) <textarea name="description" maxLength={4000} rows={3} /></label>
          <button className="button primary" disabled={mutation.busy}>{mutation.busy ? "Saving…" : "Create workspace"}</button>
          {mutation.error && <p className="notice error" role="alert">{mutation.error}</p>}
        </form>
      </Panel>}
      <div className="workspace-grid">
        <Panel title="Client workspaces">
          <RequestStatus result={workspaces} label="workspaces" />
          {workspaces.data?.workspaces.length === 0 && <p className="muted">Create a client workspace to start your first project.</p>}
          <ul className="record-list">
            {(workspaces.data?.workspaces ?? []).map((workspace) => <li key={workspace.id}>
              <Link href={`/workspaces/${encodeURIComponent(workspace.id)}`}
                aria-current={workspaceId === workspace.id ? "page" : undefined}>{workspace.clientName}</Link>
            </li>)}
          </ul>
        </Panel>
        {selected ? <WorkspaceProjects key={selected.id} workspace={selected} request={request} />
          : <Panel title="Projects">
            <p className="muted">{workspaceId && workspaces.data
              ? "This client workspace is unavailable."
              : "Select a client workspace to view its projects."}</p>
          </Panel>}
      </div>
    </>
  );
}

function WorkspaceProjects({ request, workspace }: { request: WorkspaceApi; workspace: WorkspaceRecord }) {
  const router = useRouter();
  const path = `workspaces/${encodeURIComponent(workspace.id)}/projects`;
  const projects = useRemote<{ projects: ProjectRecord[] }>(request, path);
  const [search, setSearch] = useState("");
  const [addingProject, setAddingProject] = useState(false);
  const mutation = useMutation();
  const projectList = projects.data?.projects ?? [];
  const searchText = search.trim().toLocaleLowerCase("en-GB");
  const matchingProjects = projectList.filter((project) => project.name.toLocaleLowerCase("en-GB").includes(searchText));

  async function createProject(fields: FormData) {
    const project = await request<ProjectRecord>(path, {
      method: "POST",
      body: { name: fields.get("name"), scopeDescription: fields.get("scopeDescription") },
    });
    setAddingProject(false);
    router.push(`/projects/${encodeURIComponent(project.id)}`);
  }

  return <Panel title={workspace.clientName}>
      {workspace.description && <p className="muted">{workspace.description}</p>}
      <div className="section-bar"><h3>Projects</h3>
        <button className="button secondary" aria-expanded={addingProject} onClick={() => setAddingProject(!addingProject)}>
          {addingProject ? "Cancel" : "New project"}
        </button>
      </div>
      {addingProject && <form className="form-stack compact" onSubmit={(event) => mutation.submit(event, createProject)}>
        <label>Project name <input name="name" maxLength={200} autoFocus required /></label>
        <label>Assessment scope (optional) <textarea name="scopeDescription" maxLength={8000} rows={3} /></label>
        <button className="button primary" disabled={mutation.busy}>{mutation.busy ? "Saving…" : "Create project"}</button>
        {mutation.error && <p className="notice error" role="alert">{mutation.error}</p>}
      </form>}
      <RequestStatus result={projects} label="projects" />
      {projects.data?.projects.length === 0 && <p className="muted">This client workspace has no projects yet.</p>}
      {projectList.length > 0 && <>
        <div className="form-stack compact project-search">
          <label>Search projects <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        </div>
        {matchingProjects.length === 0 && <p className="muted" role="status">No projects match your search.</p>}
        <ul className="record-list">
          {matchingProjects.map((project) => <li key={project.id}>
            <Link href={`/projects/${encodeURIComponent(project.id)}`}>
              <span>{project.name}</span><span className="state">{project.state}</span>
            </Link>
          </li>)}
        </ul>
      </>}
  </Panel>;
}

interface ProjectNote {
  id: string;
  kind: string;
  content: string;
}

interface ProjectLocation {
  section?: WorkbenchSection;
  assessmentId?: string;
  assessmentReport?: boolean;
  reportVersion?: string;
  reportSection?: number;
  evidenceExcerpt?: { versionId: string; chunkId: string };
}

export function ProjectPage({ projectId, section = "overview", ...location }: ProjectLocation & { projectId: string }) {
  const { request, role } = useWorkspaceSession();

  return role === "consultant"
    ? <ProjectWorkspace key={projectId} request={request} projectId={projectId} section={section} {...location} />
    : <UnavailablePage />;
}

function ProjectTitle({ name }: { name: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return <h1 ref={heading} tabIndex={-1}>{name}</h1>;
}

function ProjectWorkspace({ request, projectId, section, assessmentId, assessmentReport, reportVersion, reportSection,
  evidenceExcerpt }: ProjectLocation & {
  request: WorkspaceApi;
  projectId: string;
  section: WorkbenchSection;
}) {
  const path = `projects/${encodeURIComponent(projectId)}`;
  const project = useRemote<ProjectDetail>(request, path);
  const lifecycle = useMutation();
  const [statusMessage, setStatusMessage] = useState("");
  const details = project.data;

  async function saveProjectUpdate(currentProject: ProjectDetail, endpoint: "state" | "preparation",
    changes: Record<string, unknown>, confirmation: string) {
    setStatusMessage("");
    try {
      const updated = await request<ProjectRecord>(`${path}/${endpoint}`, {
        method: "PATCH",
        body: { ...changes, recordVersion: currentProject.recordVersion },
      });
      project.updateData(() => ({ ...updated, agent: currentProject.agent }));
      setStatusMessage(confirmation);
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.code === "stale_project_version") project.reload();
      throw error;
    }
  }

  const updatingProject = lifecycle.busy || project.loading;
  const displayedSection = section === "assessments" && assessmentId ? (assessmentReport ? "reports" : "review") : section;
  const nestedPage = Boolean((section === "assessments" && assessmentId) || evidenceExcerpt);

  if (!details) return <div className="project-page">
    <Link className="back-link" href="/">All client workspaces</Link>
    <RequestStatus result={project} label="project details" />
  </div>;

  return (
    <ConsultantWorkbench
      projectPath={path}
      workspaceId={details.clientWorkspaceId}
      section={displayedSection}
      nestedPage={nestedPage}
    >
      <div className="workspace-heading project-heading">
        <ProjectTitle name={details.name} />
        {section === "overview" && details.state !== "archived" && <form className="project-action" onSubmit={(event) => lifecycle.submit(event, async () => {
          const state = details.state === "open" ? "closed" : "open";
          await saveProjectUpdate(details, "state", { state }, state === "open" ? "Project reopened." : "Project closed.");
        })}>
          <button className="button secondary" disabled={updatingProject}>
            {lifecycle.busy ? "Updating project…" : details.state === "open" ? "Close project" : "Reopen project"}
          </button>
        </form>}
        {section !== "overview" && details.state === "closed" && <Link className="back-link" href={`/${path}`}>
          Closed project settings
        </Link>}
      </div>
      <RequestStatus result={project} label="project details" />
      {lifecycle.error && <p className="notice error" role="alert">{lifecycle.error}</p>}
      {statusMessage && <p className="notice" role="status">{statusMessage}</p>}
      {section === "overview" && <>
        <ProjectWorkbench request={request} path={path} project={details} />
        <ProjectNotes request={request} path={`${path}/memory`}
          editable={details.state === "open"} updatingProject={updatingProject} />
        <details className="panel project-assignment">
          <summary>Project agent assignment</summary>
          <dl className="project-meta">
            <div><dt>Agent template</dt><dd>{details.agent?.templateVersion ?? "Unavailable"}</dd></div>
            {details.agent && <div><dt>Knowledge version</dt><dd>{details.agent.knowledgeVersion}</dd></div>}
          </dl>
        </details>
      </>}
      {section === "evidence" && (evidenceExcerpt ? <ProjectEvidenceExcerpt request={request} path={`${path}/evidence`}
        versionId={evidenceExcerpt.versionId} chunkId={evidenceExcerpt.chunkId} /> : <>
        <ProjectEvidenceFiles request={request} path={`${path}/evidence`} editable={details.state === "open" && !updatingProject} />
        <ProjectEvidenceRegister request={request} path={`${path}/evidence-references`}
          editable={details.state === "open"} updatingProject={updatingProject} />
      </>)}
      {(section === "knowledge" || section === "search") && <ProjectKnowledgeView key={`${section}:${assessmentId ?? "library"}`}
        request={request} path={path} initialAssessmentId={assessmentId} section={section} />}
      {(section === "review" || section === "reports") && <AssessmentDirectory request={request} projectPath={path} section={section} />}
      {section === "usage" && <ProjectUsageView request={request} path={path} />}
      {section === "assessments" && (assessmentId
        ? (assessmentReport
          ? <AssessmentReportView key={`${assessmentId}:${reportVersion ?? ""}:${reportSection ?? 0}`} request={request}
            assessmentPath={`${path}/assessments/${encodeURIComponent(assessmentId)}`} editable={details.state === "open"}
            initialVersion={reportVersion} initialSection={reportSection} />
          : <AssessmentReviewPage key={assessmentId} request={request} listPath={`${path}/assessments`}
            assessmentId={assessmentId} knowledgePath={`${path}/search?assessment=${encodeURIComponent(assessmentId)}`}
            evidencePath={`${path}/evidence`} editable={details.state === "open"} />)
        : <AssessmentWorkspace request={request} projectPath={path} projectScope={details.scopeDescription}
          editable={details.state === "open"} />)}
      {section === "preparation" && <ProjectPreparation request={request} path={path} project={details}
        updatingProject={updatingProject} onToggleReadiness={(event) => lifecycle.submit(event, () =>
          saveProjectUpdate(details, "preparation", { readyForManualReview: !details.readyForManualReview },
            "Review pack status saved."))} />}
    </ConsultantWorkbench>
  );
}

const evidenceStatusLabels = {
  supports: "Supports the observation", partial: "Partial support", "does-not-demonstrate": "Does not demonstrate",
  "needs-review": "Needs review", "not-applicable": "Not applicable",
} as const;

const reviewDateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

type FindingFilter = "all" | "pending" | "reviewed" | "stale" | ReviewPriority;

function matchesFindingFilter(finding: AssessmentFinding, filter: FindingFilter) {
  if (filter === "all") return true;
  if (filter === "stale") return !finding.evidenceCurrent;
  if (!finding.evidenceCurrent) return false;
  if (filter === "pending") return !finding.review;
  if (filter === "reviewed") return Boolean(finding.review);
  return finding.review?.priority === filter;
}

function AssessmentReviewPage({ request, listPath, assessmentId, knowledgePath, evidencePath, editable }: {
  request: WorkspaceApi;
  listPath: string;
  assessmentId: string;
  knowledgePath: string;
  evidencePath: string;
  editable: boolean;
}) {
  const path = `${listPath}/${encodeURIComponent(assessmentId)}`;
  const result = useRemote<AssessmentDetail>(request, path);
  const assessment = result.data;
  const [filter, setFilter] = useState<FindingFilter>("all");
  const filterInput = useRef<HTMLSelectElement>(null);
  const [saved, setSaved] = useState<{ findingId: string; revision: number } | null>(null);
  const visibleCount = assessment?.findings.filter((finding) => matchesFindingFilter(finding, filter)).length;
  const pendingCount = assessment?.findings.filter((finding) => matchesFindingFilter(finding, "pending")).length;
  useNavigatedAnchor(Boolean(assessment));

  useEffect(() => {
    if (!saved) return;
    const finding = document.getElementById(`finding-${saved.findingId}`);
    if (finding?.closest("[hidden]")) filterInput.current?.focus();
    else finding?.focus({ preventScroll: true });
  }, [saved]);

  function updateReview(findingId: string, review: AssessmentReview) {
    result.updateData((current) => ({
      ...current,
      findings: current.findings.map((finding) => finding.id === findingId ? { ...finding, review } : finding),
    }));
    setSaved({ findingId, revision: review.revision });
  }

  return <div>
    <div className="section-bar assessment-actions">
      <Link className="back-link" href={`/${listPath}`}>Back to project assessments</Link>
      {assessment && <Link className="back-link" href={`/${knowledgePath}`}>Search this assessment</Link>}
      {assessment && <Link className="button secondary report-link" href={`/${path}/report`}>Open report</Link>}
    </div>
    <Panel title={assessment?.title ?? "Assessment"}>
      <RequestStatus result={result} label="assessment" />
      {assessment?.brief && <div className="assessment-brief">
        <strong>{assessmentModeLabels[assessment.brief.mode]}</strong>
        <p>{assessment.brief.scope}</p>
        {assessment.brief.standards.length > 0 && <p className="muted">{assessment.brief.standards.join(" · ")}</p>}
        {assessment.brief.mode === "discovery" && <p className="muted">Candidate uses for a later scoped review.</p>}
      </div>}
      {assessment?.summary && <p className="assessment-narrative">{assessment.summary}</p>}
      {!!assessment?.documents.length && <details className="assessment-source assessment-document-register">
        <summary>Document review ({assessment.documents.length})</summary>
        <ul className="notes-list">{assessment.documents.map((document) => <li key={document.evidenceVersionId}>
          <p><strong>{document.title}</strong></p>
          <p className="muted">{document.documentType} · {document.readability}</p>
          <p>{document.controlStatus}</p>
          {document.limitations.map((limitation, index) => <p key={index}>{limitation}</p>)}
        </li>)}</ul>
      </details>}
      {!!assessment?.limitations.length && <div className="assessment-document-register">
        <h3>Assessment limitations</h3>
        <ul>{assessment.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>
      </div>}
      <div role="status">{saved && <p className="notice">Review decision saved.</p>}</div>
      {assessment && <section className="finding-review-list" aria-labelledby="finding-review-heading">
        <div className="finding-toolbar">
          <div>
            <h3 id="finding-review-heading">Findings</h3>
            <p className="muted" role="status">Showing {visibleCount} of {assessment.findings.length} findings · {pendingCount} awaiting review</p>
          </div>
          <label>Filter findings <select ref={filterInput} value={filter}
            onChange={(event) => { setSaved(null); setFilter(event.target.value as FindingFilter); }}>
            <option value="all">All findings</option>
            <option value="pending">Awaiting review</option>
            <option value="reviewed">Reviewed</option>
            <option value="stale">Evidence needs updating</option>
            {reviewPriorities.map((priority) => <option key={priority} value={priority}>
              {reviewPriorityLabels[priority]} confirmed priority
            </option>)}
          </select></label>
        </div>
        {visibleCount === 0 && <p className="muted">No findings match this filter.</p>}
        <div className="assessment-findings">
          {assessment.findings.map((finding, position) => <div key={finding.id} hidden={!matchesFindingFilter(finding, filter)}>
            <FindingReview key={finding.review?.revision ?? 0} finding={finding} reference={assessmentFindingReference(position)}
              editable={editable} request={request} documentReview={assessment.mode === "targeted" || assessment.mode === "discovery"}
              evidencePath={evidencePath}
              path={`${path}/findings/${encodeURIComponent(finding.id)}/review`}
              onSaved={(review) => updateReview(finding.id, review)} onReload={result.reload} />
          </div>)}
        </div>
      </section>}
    </Panel>
  </div>;
}

function FindingReview({ finding, reference, editable, request, path, evidencePath, onSaved, onReload, documentReview }: {
  finding: AssessmentFinding;
  reference: string;
  editable: boolean;
  request: WorkspaceApi;
  path: string;
  evidencePath: string;
  onSaved: (review: AssessmentReview) => void;
  onReload: () => void;
  documentReview: boolean;
}) {
  const mutation = useMutation();
  const review = finding.review;
  const [editing, setEditing] = useState(!review);
  const [decision, setDecision] = useState<string>(review?.decision ?? "");
  const details = finding.reviewDetails;
  const suggestedPriority = details?.suggestedPriority;
  const decisionLabels = details?.candidate ? candidateReviewLabels : assessmentReviewLabels;

  async function saveReview(fields: FormData) {
    const saved = await request<AssessmentReview>(path, {
      method: "POST",
      body: {
        decision: fields.get("decision"),
        note: fields.get("note"),
        reviewDate: fields.get("reviewDate"),
        priority: fields.get("priority") || null,
        previousRevision: review?.revision ?? 0,
      },
    });
    onSaved(saved);
  }

  const canSave = editable && finding.evidenceCurrent;
  const hasFrameworkOutcome = !documentReview && details?.criterionBasis === "framework";
  const frameworkResult = details?.frameworkResult;

  return <section className="assessment-finding" id={`finding-${finding.id}`} tabIndex={-1}>
    <div className="assessment-analysis">
      <p className="eyebrow">{[reference, details?.standard, finding.criterionReference].filter(Boolean).join(" · ")}</p>
      <h3>{finding.title}</h3>
      {details?.candidate && <p className="muted">Candidate evidence use</p>}
      {hasFrameworkOutcome ? <dl className="finding-outcomes" aria-label="Draft finding outcomes">
        <div><dt>Standalone outcome</dt><dd>{frameworkResult?.localOutcome ?? "Not recorded"}</dd></div>
        <div><dt>Integrated outcome</dt><dd>{frameworkResult ? (frameworkResult.integratedOutcome ?? "Not recorded") : finding.outcome}</dd></div>
      </dl> : documentReview && details ? <p className="muted">{evidenceStatusLabels[details.evidenceStatus]}</p>
        : <p className="muted">Draft outcome: {finding.outcome}</p>}
      <p className="assessment-narrative">{finding.interpretation}</p>
      <p><strong>Recommended action</strong> {finding.action}</p>
      {suggestedPriority && <p><strong>Agent-suggested priority</strong> {reviewPriorityLabels[suggestedPriority]}</p>}
      {details && <details className="assessment-source">
        <summary>Applicability and verification</summary>
        <p>{details.criterionBasis === "framework" ? "Published framework requirement" : "Provisional review theme"} · {details.evidenceRole}</p>
        {frameworkResult && <p><strong>Applicability</strong> {frameworkResult.applicability}</p>}
        <p>{details.applicability}</p>
        <p>{details.verification}</p>
        {details.evidenceLimitations.length > 0 && <ul>{details.evidenceLimitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul>}
      </details>}
      {finding.citations.map((citation) => <details className="assessment-source"
        id={`source-${finding.id}-${citation.chunkId}`} key={citation.chunkId}>
        <summary>{citation.title ?? "Unavailable evidence"} · {citation.sourceAnchor}</summary>
        <p className="assessment-narrative">{citation.excerpt ?? "This evidence version is no longer available for review."}</p>
        {citation.title && citation.excerpt !== null && <Link className="back-link"
          href={`/${evidencePath}/${encodeURIComponent(citation.evidenceVersionId)}?excerpt=${encodeURIComponent(citation.chunkId)}`}>
          Open this extract
        </Link>}
      </details>)}
    </div>
    <div className="assessment-human-review">
      <h4>Human review</h4>
      {!finding.evidenceCurrent && <p className="notice" role="status">
        The cited evidence changed or was withdrawn. Run a new assessment before reviewing this finding.
      </p>}
      {review && <div className="assessment-review-result">
        <p><strong>{finding.evidenceCurrent ? "Current decision" : "Previous decision"}</strong></p>
        <p>{decisionLabels[review.decision]}</p>
        {review.priority && <p><strong>Consultant priority</strong> {reviewPriorityLabels[review.priority]}</p>}
        <p className="muted">{review.reviewerName} · <time dateTime={review.reviewDate}>
          {reviewDateFormat.format(new Date(review.reviewDate))}
        </time></p>
        {review.note && <p className="assessment-narrative">{review.note}</p>}
      </div>}
      {canSave && review && <button type="button" className="button secondary assessment-revise"
        aria-expanded={editing} disabled={mutation.busy} onClick={() => {
          setDecision(review.decision);
          setEditing(!editing);
        }}>
        {editing ? "Cancel revision" : "Revise decision"}
      </button>}
      {canSave && editing && <form className="form-stack compact"
        onSubmit={(event) => mutation.submit(event, saveReview)}>
        <label>Decision <select name="decision" value={decision} required onChange={(event) => setDecision(event.target.value)}>
          <option value="" disabled>Choose a decision</option>
          {Object.entries(decisionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        {decision !== "rejected" && <label><span id={`priority-label-${finding.id}`}>Priority</span>
          <select name="priority" aria-labelledby={`priority-label-${finding.id}`} defaultValue={review?.priority ?? ""} required={Boolean(suggestedPriority)}>
          <option value="" disabled={Boolean(suggestedPriority)}>{suggestedPriority ? "Confirm or change priority" : "No priority recorded"}</option>
          {reviewPriorities.map((priority) => <option key={priority} value={priority}>
            {reviewPriorityLabels[priority]}{priority === suggestedPriority ? " (agent suggestion)" : ""}
          </option>)}
        </select></label>}
        <label>Review date <input name="reviewDate" type="date" defaultValue={review?.reviewDate ?? ""} required /></label>
        <label>Review note or approved replacement wording
          <textarea name="note" maxLength={8000} rows={3} defaultValue={review?.note ?? ""} />
        </label>
        <p className="muted">Provide a reason when rejecting a finding or replacement wording when amending it.</p>
        <button className="button primary" disabled={mutation.busy}>{mutation.busy ? "Saving…" : "Save review"}</button>
        {mutation.error && <div className="request-error">
          <p className="notice error" role="alert">{mutation.error}</p>
          <button type="button" className="button secondary" onClick={onReload}>Reload assessment</button>
        </div>}
      </form>}
      {!canSave && finding.evidenceCurrent && !review && <p className="muted">Reopen the project to save a review.</p>}
    </div>
  </section>;
}

function ProjectEvidenceRegister({ request, path, editable, updatingProject }: {
  request: WorkspaceApi;
  path: string;
  editable: boolean;
  updatingProject: boolean;
}) {
  const evidence = useRemote<{ references: EvidenceReference[] }>(request, path);
  const mutation = useMutation();
  const [showForm, setShowForm] = useState(false);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const references = evidence.data?.references ?? [];
  const query = search.trim().toLocaleLowerCase("en-GB");
  const matches = references.filter((reference) => [reference.title, reference.evidenceType, reference.sourceReference]
    .some((value) => value.toLocaleLowerCase("en-GB").includes(query)));

  async function saveReference(fields: FormData) {
    setStatus("");
    await request<EvidenceReference>(path, {
      method: "POST",
      body: {
        title: fields.get("title"),
        evidenceType: fields.get("evidenceType"),
        sourceReference: fields.get("sourceReference"),
        note: fields.get("note"),
      },
    });
    setSearch("");
    setStatus("Evidence reference saved.");
    evidence.reload();
  }

  return <Panel title="Evidence references">
    <p className="muted">Record where a reviewer can find the original evidence.</p>
    {editable && <div className="section-bar">
      <button className="button secondary" aria-expanded={showForm} disabled={updatingProject || mutation.busy}
        onClick={() => setShowForm(!showForm)}>{showForm ? "Cancel" : "Add evidence reference"}</button>
    </div>}
    {editable && showForm && <form className="form-stack compact" onSubmit={(event) => mutation.submit(event, saveReference)}>
      <label>Evidence title <input name="title" maxLength={160} required autoFocus /></label>
      <label>Evidence type <select name="evidenceType" defaultValue="" required>
        <option value="" disabled>Choose a type</option>
        {evidenceReferenceTypes.map((type) => <option key={type}>{type}</option>)}
      </select></label>
      <label>Where to find it <input name="sourceReference" maxLength={500} required /></label>
      <label>Evidence note (optional) <textarea name="note" maxLength={3000} rows={3} /></label>
      <button className="button primary" disabled={mutation.busy || updatingProject}>
        {mutation.busy ? "Saving…" : "Save reference"}
      </button>
      {mutation.error && <p className="notice error" role="alert">{mutation.error}</p>}
    </form>}
    {status && <p className="notice" role="status">{status}</p>}
    <RequestStatus result={evidence} label="evidence references" />
    {evidence.data?.references.length === 0 && <p className="muted">This project has no evidence references yet.</p>}
    {references.length > 0 && <>
      <div className="form-stack compact project-search">
        <label>Search evidence references <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      </div>
      {matches.length === 0 && <p className="muted" role="status">No references match your search.</p>}
      <EvidenceReferenceList references={matches} />
    </>}
  </Panel>;
}

function EvidenceReferenceList({ references }: { references: EvidenceReference[] }) {
  return <ul className="notes-list evidence-reference-list">
    {references.map((reference) => <li key={reference.id}>
      <h3>{reference.title}</h3>
      <p className="muted">{reference.evidenceType}</p>
      <p><strong>Location</strong> {reference.sourceReference}</p>
      {reference.note && <p>{reference.note}</p>}
    </li>)}
  </ul>;
}

function ProjectPreparation({ request, path, project, updatingProject, onToggleReadiness }: {
  request: WorkspaceApi;
  path: string;
  project: ProjectDetail;
  updatingProject: boolean;
  onToggleReadiness: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const evidence = useRemote<{ references: EvidenceReference[] }>(request, `${path}/evidence-references`);
  const notes = useRemote<{ entries: ProjectNote[] }>(request, `${path}/memory`);
  const consultantNotes = notes.data?.entries.filter((note) => note.kind === "consultant_message");
  const readyToExport = Boolean(evidence.data && consultantNotes && !evidence.loading && !notes.loading && !updatingProject);

  function downloadSummary() {
    if (!readyToExport || !evidence.data || !consultantNotes) return;

    const summary = {
      formatVersion: 1,
      project: {
        id: project.id,
        name: project.name,
        assessmentScope: project.scopeDescription,
        state: project.state,
        readyForManualReview: project.readyForManualReview,
        recordVersion: project.recordVersion,
      },
      evidenceReferences: evidence.data.references,
      recentConsultantNotes: consultantNotes.map((note) => note.content),
    };
    const file = new Blob([JSON.stringify(summary, null, 2)], { type: "application/json" });
    const downloadUrl = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = `cliath-preparation-${project.id}.json`;
    link.click();
    // The browser needs the object URL until it has started the download.
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  }

  return <div className="preparation-output">
    <Panel title="Review pack">
      <p className="muted">Use this pack to hand over the project scope, evidence references and notes for manual review.</p>
      <p className="preparation-status" role="status">{project.readyForManualReview ? "Ready for manual review" : "In preparation"}</p>
      <div className="preparation-actions">
        {project.state === "open" && <form onSubmit={onToggleReadiness}>
          <button className="button primary" disabled={updatingProject}>
            {project.readyForManualReview ? "Mark as in preparation" : "Mark ready for manual review"}
          </button>
        </form>}
        <button className="button secondary" disabled={!readyToExport} onClick={() => window.print()}>Print summary</button>
        <button className="button secondary" disabled={!readyToExport} onClick={downloadSummary}>Download JSON</button>
      </div>
      <h3>Assessment scope</h3>
      <p className="project-scope">{project.scopeDescription || "No assessment scope has been recorded."}</p>
      <h3>Evidence references</h3>
      <RequestStatus result={evidence} label="evidence references" />
      {evidence.data && (evidence.data.references.length > 0
        ? <EvidenceReferenceList references={evidence.data.references} />
        : <p className="muted">No evidence references recorded.</p>)}
      <h3>Recent consultant notes</h3>
      <RequestStatus result={notes} label="project notes" />
      {consultantNotes && (consultantNotes.length > 0
        ? <ul className="notes-list">{consultantNotes.map((note) => <li key={note.id}>{note.content}</li>)}</ul>
        : <p className="muted">No consultant notes recorded.</p>)}
    </Panel>
  </div>;
}

function ProjectNotes({ request, path, editable, updatingProject }: {
  request: WorkspaceApi;
  path: string;
  editable: boolean;
  updatingProject: boolean;
}) {
  const notes = useRemote<{ entries: ProjectNote[] }>(request, path);
  const mutation = useMutation();

  return <Panel title="Project notes">
      <RequestStatus result={notes} label="project notes" />
      {notes.data?.entries.length === 0 && <p className="muted">No notes on this project yet.</p>}
      <ul className="notes-list">{(notes.data?.entries ?? []).map((note) => <li key={note.id}>
        {note.kind === "agent_message" && <strong className="note-label">Agent draft</strong>}
        {note.content}
      </li>)}</ul>
      {editable && <form className="form-stack compact" onSubmit={(event) => mutation.submit(event, async (fields) => {
        await request(path, { method: "POST", body: { content: fields.get("content") } });
        notes.reload();
      })}>
        <label>Add a note <textarea name="content" maxLength={16000} rows={3} required /></label>
        <button className="button primary" disabled={mutation.busy || updatingProject}>{mutation.busy ? "Saving…" : "Save note"}</button>
        {mutation.error && <p className="notice error" role="alert">{mutation.error}</p>}
      </form>}
  </Panel>;
}

interface ConsultantRecord {
  id: string;
  email: string;
  displayName: string;
  state: string;
  maximumOpenProjects: number;
  openProjectCount: number;
  consumedTokens: string;
  consumedCostGbp: string;
}

function Administration({ request }: { request: WorkspaceApi }) {
  const result = useRemote<{ consultants: ConsultantRecord[] }>(request, "admin/consultants");

  return <>
    <div className="workspace-heading"><div><p className="eyebrow">Administration</p><h1>Consultant accounts</h1></div></div>
    <RequestStatus result={result} label="consultant accounts" />
    {result.data?.consultants.length === 0 && <p className="muted">No consultant accounts are provisioned.</p>}
    <div className="admin-list">{result.data?.consultants.map((consultant) => (
      <ConsultantAccess key={consultant.id} consultant={consultant} request={request} reload={result.reload} />
    ))}</div>
  </>;
}

function ConsultantAccess({ consultant, request, reload }: {
  consultant: ConsultantRecord;
  request: WorkspaceApi;
  reload: () => void;
}) {
  const allowance = useMutation();
  const access = useMutation();
  const path = `admin/consultants/${encodeURIComponent(consultant.id)}`;

  return <Panel title={consultant.displayName}>
    <p className="muted">{consultant.email}</p>
    <dl className="project-meta"><div><dt>Open projects</dt><dd>{consultant.openProjectCount}</dd></div>
      <div><dt>Consumed tokens</dt><dd>{consultant.consumedTokens}</dd></div>
      <div><dt>Recorded cost</dt><dd>£{consultant.consumedCostGbp}</dd></div></dl>
    <div className="admin-controls">
      <form key={consultant.maximumOpenProjects} className="form-stack compact" onSubmit={(event) => allowance.submit(event, async (fields) => {
        await request(`${path}/allowance`, { method: "PATCH", body: { maximumOpenProjects: Number(fields.get("limit")) } });
        reload();
      })}>
        <label>Open project limit <input name="limit" type="number" min={0} step={1} defaultValue={consultant.maximumOpenProjects} required /></label>
        <button className="button secondary" disabled={allowance.busy}>Save limit</button>
        {allowance.error && <p className="notice error" role="alert">{allowance.error}</p>}
      </form>
      <form key={consultant.state} className="form-stack compact" onSubmit={(event) => access.submit(event, async (fields) => {
        await request(`${path}/state`, { method: "PATCH", body: { state: fields.get("state") } });
        reload();
      })}>
        <label>Account access <select name="state" defaultValue={consultant.state}>
          <option value="invited">Invited</option><option value="active">Active</option><option value="suspended">Suspended</option>
        </select></label>
        <button className="button secondary" disabled={access.busy}>Save access</button>
        {access.error && <p className="notice error" role="alert">{access.error}</p>}
      </form>
    </div>
  </Panel>;
}
