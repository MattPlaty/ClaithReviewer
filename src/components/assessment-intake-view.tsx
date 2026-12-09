"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  assessmentAudienceLabels, assessmentModeLabels, assessmentModes, assessmentStandards,
  baselineStandards, defaultBaselineStandards, documentProfiles, maximumAssessmentSources,
} from "../domain/assessment-catalogue.ts";
import type { AssessmentMode, AssessmentStandard } from "../domain/assessment-catalogue.ts";
import type { AssessmentRequestSummary, ProjectAssessmentActivity } from "../domain/assessment-review.ts";
import type { ProjectEvidenceVersion } from "../domain/project-evidence.ts";
import { Panel, RequestStatus, useMutation, useRemote } from "./workspace-controls.tsx";
import type { WorkspaceApi } from "./workspace-api.ts";

const requestStates: Record<AssessmentRequestSummary["state"], string> = {
  pending_dispatch: "Waiting for the project agent",
  queued: "Queued",
  running: "In progress",
  failed: "Could not complete",
  cancelled: "Cancelled",
};
const assessmentDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const statusRefreshIntervalMs = 10_000;

function requestInProgress(request: AssessmentRequestSummary) {
  return request.state !== "failed" && request.state !== "cancelled";
}

export function AssessmentWorkspace({ request, projectPath, projectScope, editable }: {
  request: WorkspaceApi;
  projectPath: string;
  projectScope: string;
  editable: boolean;
}) {
  const assessmentPath = `${projectPath}/assessments`;
  const result = useRemote<ProjectAssessmentActivity>(request, assessmentPath);
  const [displayIntake, setDisplayIntake] = useState(false);
  const [submittedTaskId, setSubmittedTaskId] = useState<string | null>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const activeCount = result.data?.requests.filter(requestInProgress).length ?? 0;
  const submittedRequest = result.data?.requests.find((item) => item.id === submittedTaskId);
  const submittedAssessment = result.data?.assessments.find((item) => item.taskId === submittedTaskId);
  const { loading, reload } = result;

  useEffect(() => {
    if (!activeCount || loading) return;
    let timer: number | undefined;

    // Refresh only while the consultant can see the activity. Let each request finish before scheduling another.
    function scheduleRefresh() {
      window.clearTimeout(timer);
      if (document.visibilityState === "visible") timer = window.setTimeout(reload, statusRefreshIntervalMs);
    }

    scheduleRefresh();
    document.addEventListener("visibilitychange", scheduleRefresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", scheduleRefresh);
    };
  }, [activeCount, loading, reload]);

  useEffect(() => {
    if (!displayIntake && restoreFocus.current) {
      startButton.current?.focus();
      restoreFocus.current = false;
    }
  }, [displayIntake]);

  function closeIntake() {
    restoreFocus.current = true;
    setDisplayIntake(false);
  }

  return <div className="assessment-workspace">
    {editable && displayIntake && result.data?.intakeEnabled && <AssessmentIntake request={request}
      projectPath={projectPath} projectScope={projectScope} onCancel={closeIntake}
      onSubmitted={(taskId) => {
        closeIntake();
        setSubmittedTaskId(taskId);
        reload();
      }} />}
    <Panel title="Assessment and document intake">
      <Link className="back-link" href={`/${projectPath}/evidence`}>Open project evidence</Link>
      {!result.data && <RequestStatus result={result} label="assessments" />}
      <div role="status">
        {submittedAssessment ? <div className="assessment-completion">
          <p><strong>{submittedAssessment.title}</strong> is ready to review.</p>
          <Link className="back-link" href={`/${assessmentPath}/${encodeURIComponent(submittedAssessment.id)}`}>Review this assessment</Link>
        </div> : submittedTaskId && !result.error && <p className="notice">{submittedRequest
          ? `${submittedRequest.title} · ${requestStates[submittedRequest.state]}`
          : "Assessment requested. Check its progress below."}</p>}
      </div>
      {result.data && <>
        {!submittedTaskId && <p className="visually-hidden" role="status">
          {activeCount} in progress. {result.data.assessments.length} saved assessments.
        </p>}
        {editable && result.data.intakeEnabled && !displayIntake && <button ref={startButton} type="button" className="button primary"
          onClick={() => setDisplayIntake(true)}>Start assessment</button>}
        {editable && !result.data.intakeEnabled && <p className="muted">New assessment requests are unavailable in this environment.</p>}
        {result.data.requests.length > 0 && <section className="assessment-request-list">
          <div className="section-bar">
            <h3>Recent requests</h3>
            <button type="button" className="text-button" aria-disabled={loading}
              onClick={() => { if (!loading) reload(); }}>Refresh status</button>
          </div>
          <ul className="assessment-records">{result.data.requests.map((item) => <li key={item.id}>
            <div>
              <p><strong>{item.title}</strong></p>
              <p className="muted">{assessmentModeLabels[item.mode]} · <time dateTime={item.createdAt}>
                {assessmentDate.format(new Date(item.createdAt))}
              </time></p>
            </div>
            <p className="assessment-request-state" data-state={item.state}>{requestStates[item.state]}</p>
          </li>)}</ul>
        </section>}
        <section className="assessment-history">
          <h3>Saved assessments</h3>
          {result.data.assessments.length === 0 && <p className="muted">Completed assessments will appear here for review and reporting.</p>}
          <ul className="assessment-records">{result.data.assessments.map((assessment) => {
            const reviewUrl = `/${assessmentPath}/${encodeURIComponent(assessment.id)}`;
            return <li key={assessment.id}>
              <div>
                <Link className="assessment-title-link" href={reviewUrl}>{assessment.title}</Link>
                <p className="muted">{assessment.mode && `${assessmentModeLabels[assessment.mode]} · `}
                  <time dateTime={assessment.createdAt}>{assessmentDate.format(new Date(assessment.createdAt))}</time>
                </p>
              </div>
              <Link className="back-link" href={`${reviewUrl}/report`} aria-label={`Open report for ${assessment.title}`}>Open report</Link>
            </li>;
          })}</ul>
        </section>
      </>}
    </Panel>
  </div>;
}

function AssessmentIntake({ request, projectPath, projectScope, onSubmitted, onCancel }: {
  request: WorkspaceApi;
  projectPath: string;
  projectScope: string;
  onSubmitted: (taskId: string) => void;
  onCancel: () => void;
}) {
  const [mode, setMode] = useState<AssessmentMode>("baseline");
  const modeInput = useRef<HTMLSelectElement>(null);
  const requestId = useRef<string | null>(null);
  const submit = useMutation();
  const evidence = useRemote<{ files: ProjectEvidenceVersion[] }>(request, `${projectPath}/evidence`);
  const readyFiles = evidence.data?.files.filter((file) => file.latest && file.state === "ready");
  const standards: readonly AssessmentStandard[] = mode === "baseline" ? baselineStandards : assessmentStandards;
  useEffect(() => { modeInput.current?.focus(); }, []);

  async function queueAssessment(fields: FormData) {
    const evidenceVersionIds = fields.getAll("evidence");
    if (evidenceVersionIds.length < 1 || evidenceVersionIds.length > maximumAssessmentSources) {
      throw new Error(`Select between 1 and ${maximumAssessmentSources} ready evidence files.`);
    }
    const selectedStandards = fields.getAll("standards");
    if (mode === "targeted" && selectedStandards.length === 0) throw new Error("Select at least one target standard.");

    const assessment: Record<string, unknown> = {
      mode, standards: selectedStandards, title: fields.get("title"), scope: fields.get("scope"), audience: fields.get("audience"),
    };
    if (mode !== "baseline") {
      assessment.profile = fields.get("profile");
      assessment.purpose = fields.get("purpose");
    }

    requestId.current ??= crypto.randomUUID();
    const task = await request<{ id: string }>(`${projectPath}/assessments`, {
      method: "POST", idempotencyKey: requestId.current, body: { assessment, evidenceVersionIds },
    });
    onSubmitted(task.id);
  }

  return <Panel title="Start assessment">
    <form className="form-stack" onChange={() => { requestId.current = null; }}
      onSubmit={(event) => submit.submit(event, queueAssessment)}>
      <fieldset className="assessment-intake-fields" disabled={submit.busy}>
        <legend className="visually-hidden">Assessment details</legend>
        <label>Assessment mode
          <select ref={modeInput} value={mode} onChange={(event) => setMode(event.target.value as AssessmentMode)}>
            {assessmentModes.map((option) => <option key={option} value={option}>{assessmentModeLabels[option]}</option>)}
          </select>
        </label>
        {mode === "targeted" && <p className="muted">Review the selected files against the standards you choose.</p>}
        {mode === "discovery" && <p className="muted">Find possible uses for evidence. Each suggestion needs a later scoped review.</p>}
        <label>Assessment title <input name="title" maxLength={200} required /></label>
        <label>Scope <textarea name="scope" rows={3} defaultValue={projectScope} maxLength={8000} required /></label>
        <label>Intended audience
          <select name="audience">
            {Object.entries(assessmentAudienceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {mode !== "baseline" && <>
          <label>Document profile
            <select name="profile">{documentProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}</select>
          </label>
          <label>Document purpose <textarea name="purpose" maxLength={4000} rows={3} required /></label>
        </>}
        {mode !== "discovery" && <fieldset key={mode} className="assessment-choice-group">
          <legend>Standards</legend>
          <div className="assessment-options">{standards.map((standard) => <label key={standard}>
            <input type="checkbox" name="standards" value={standard}
              defaultChecked={mode === "baseline" && defaultBaselineStandards.some((item) => item === standard)}
              required={mode === "baseline" && standard === "ISO 41001"} />
            <span>{standard}</span>
          </label>)}</div>
        </fieldset>}
        <fieldset className="assessment-choice-group">
          <legend>Project evidence</legend>
          <RequestStatus result={evidence} label="project evidence" />
          {readyFiles?.length === 0 && <p className="muted">Upload evidence and wait until it is ready. <Link href={`/${projectPath}/evidence`}>Open evidence</Link></p>}
          {!!readyFiles?.length && <div className="assessment-options evidence-options">{readyFiles.map((file) => <label key={file.id}>
            <input type="checkbox" name="evidence" value={file.id} />
            <span>{file.title} <span className="muted">· Version {file.version}</span></span>
          </label>)}</div>}
        </fieldset>
      </fieldset>
      {submit.error && <p className="notice error" role="alert">{submit.error}</p>}
      <div className="evidence-actions">
        <button className="button primary" disabled={submit.busy || !readyFiles?.length}>
          {submit.busy ? "Sending request…" : "Request assessment"}
        </button>
        <button type="button" className="button secondary" disabled={submit.busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  </Panel>;
}
