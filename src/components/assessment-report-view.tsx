"use client";

import { reviewPriorityLabels } from "../domain/assessment-review.ts";

import Link from "next/link";
import { useState } from "react";
import type { FormEventHandler } from "react";
import { reportFieldLabels, reportFields } from "../domain/assessment-report.ts";
import type { AssessmentReport, ReportFileFormat, ReportSection, ReportVersion } from "../domain/assessment-report.ts";
import { errorMessage, Panel, RequestStatus, useMutation, useNavigatedAnchor, useRemote } from "./workspace-controls.tsx";
import type { WorkspaceApi } from "./workspace-api.ts";

const downloadLabels: Record<ReportFileFormat, string> = {
  pdf: "PDF", html: "HTML", md: "Markdown", json: "JSON",
};

export function AssessmentReportView({ request, assessmentPath, editable, initialVersion = "", initialSection = 0 }: {
  request: WorkspaceApi;
  assessmentPath: string;
  editable: boolean;
  initialVersion?: string;
  initialSection?: number;
}) {
  const [selection, setSelection] = useState({ version: initialVersion, section: initialSection });

  return <div className="assessment-report">
    <Link className="back-link" href={`/${assessmentPath}`}>Back to assessment review</Link>
    <ReportEditor key={selection.version} request={request} assessmentPath={assessmentPath}
      editable={editable} selectedVersion={selection.version} initialSection={selection.section}
      onSelectVersion={(version) => setSelection({ version, section: 0 })} />
  </div>;
}

function ReportEditor({ request, assessmentPath, editable, selectedVersion, initialSection, onSelectVersion }: {
  request: WorkspaceApi;
  assessmentPath: string;
  editable: boolean;
  selectedVersion: string;
  initialSection: number;
  onSelectVersion: (version: string) => void;
}) {
  const path = `${assessmentPath}/report`;
  const result = useRemote<AssessmentReport>(request, selectedVersion
    ? `${path}/versions/${encodeURIComponent(selectedVersion)}` : path);
  const mutation = useMutation();
  const [selection, setSectionIndex] = useState(initialSection);
  const [message, setMessage] = useState("");
  const [downloadFormat, setDownloadFormat] = useState<ReportFileFormat>("pdf");
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const current = result.data;
  const version = current?.report;
  const sectionIndex = version?.sections[selection] ? selection : 0;
  useNavigatedAnchor(Boolean(version));
  const currentVersion = version?.version === current?.latestVersion;
  const busy = result.loading || mutation.busy;
  const canChange = Boolean(current && editable && !selectedVersion);
  const canEdit = Boolean(canChange && version?.status === "draft" && !current?.stale);

  async function save(operation: string, method: "POST" | "PATCH", body: Record<string, unknown>) {
    if (!current) return;
    setMessage("");
    const saved = await request<ReportVersion>(`${path}${operation}`, {
      method, body: { previousVersion: current.latestVersion, ...body },
    });
    setMessage(saved.status === "issued" ? `Issued report version ${saved.version}.` : `Saved draft version ${saved.version}.`);
    result.reload();
  }

  async function download() {
    if (!version || downloading) return;
    setDownloading(true);
    setDownloadError("");
    try {
      const file = await request.download(`${path}/versions/${encodeURIComponent(version.id)}/file/${downloadFormat}`);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `cliath-report-v${version.version}.${downloadFormat}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setDownloadError(errorMessage(error));
    } finally {
      setDownloading(false);
    }
  }

  return <Panel title={version?.title ?? "Assessment report"}>
    <RequestStatus result={result} label="report" />
    <div role="status">{message && <p className="notice">{message}</p>}</div>
    {mutation.error && <div className="request-error">
      <p className="notice error" role="alert">{mutation.error}</p>
      <button className="button secondary" onClick={result.reload}>Reload report</button>
    </div>}
    {current && <>
      {!version && <p className="muted">Create a draft from the assessment’s saved findings and review decisions.</p>}
      {version && <div className="report-version-bar">
        <strong>{version.status === "draft" ? "Draft" : "Issued"} version {version.version}</strong>
        {version.issuedBy && <span>Issued by {version.issuedBy}</span>}
        <label>Report version <select value={selectedVersion} disabled={busy}
          onChange={(event) => onSelectVersion(event.target.value)}>
          <option value="">Latest version</option>
          {current.versions.map((entry) => <option key={entry.id} value={entry.id}>
            Version {entry.version} · {entry.status}
          </option>)}
        </select></label>
      </div>}
      {current.stale && version?.status === "draft" && <p className="notice">
        The evidence or review changed after this draft. A fresh draft uses the current findings. This version stays in the history.
      </p>}
      {canChange && (!version || current.stale || version.status === "issued") && <form className="report-actions"
        onSubmit={(event) => mutation.submit(event, () => save("", "POST", {}))}>
        <button className="button primary" disabled={busy}>{version ? "Create fresh draft" : "Create draft"}</button>
      </form>}
      {version && (!current.stale || version.status === "issued") && <>
        <div className="report-actions">
          <label>Download format <select value={downloadFormat} disabled={downloading}
            onChange={(event) => setDownloadFormat(event.target.value as ReportFileFormat)}>
            {Object.entries(downloadLabels).map(([format, label]) => <option key={format} value={format}>{label}</option>)}
          </select></label>
          <button className="button secondary" disabled={downloading} onClick={download}>
            {downloading ? "Preparing download…" : `Download ${downloadLabels[downloadFormat]}`}
          </button>
        </div>
        {downloadError && <p className="notice error" role="alert">{downloadError}</p>}
      </>}
      {version && <details className="report-block" id="document-control">
        <summary>Document control</summary>
        {canEdit ? <form key={version.id} className="form-stack compact"
          onSubmit={(event) => mutation.submit(event, (fields) => save("/document-control", "PATCH", {
            fields: Object.fromEntries(fields),
          }))}>
          {reportFields.map((field) => <label key={field}><span id={`report-control-${field}`}>{reportFieldLabels[field]}</span>
            {field === "scope" || field === "objective"
              ? <textarea name={field} aria-labelledby={`report-control-${field}`} rows={3} maxLength={8000} defaultValue={version.documentControl[field]} />
              : <input name={field} aria-labelledby={`report-control-${field}`} maxLength={200} type={field === "reportDate" || field === "reviewDate" ? "date" : "text"}
                defaultValue={version.documentControl[field]} />}
          </label>)}
          <button className="button primary" disabled={busy}>Save document control</button>
        </form> : <dl className="project-meta">
          {reportFields.map((field) => <div key={field}>
            <dt>{reportFieldLabels[field]}</dt><dd>{version.documentControl[field] || "Pending"}</dd>
          </div>)}
        </dl>}
      </details>}
      {version && <div className="report-block">
        <h3>Report sections</h3>
        <div className="form-stack compact">
          <label>Section <select value={sectionIndex} onChange={(event) => setSectionIndex(Number(event.target.value))}>
            {version.sections.map((section, index) => <option key={section.title} value={index}>{index + 1}. {section.title}</option>)}
          </select></label>
        </div>
        <ReportSectionView key={`${version.id}:${sectionIndex}`} section={version.sections[sectionIndex]}
          assessmentPath={assessmentPath} editable={canEdit} busy={busy} onSave={(event) => mutation.submit(event, (fields) =>
            save("/section", "PATCH", { index: sectionIndex, body: fields.get("body") }))} />
      </div>}
      {version && currentVersion && version.status === "draft" && <div className="report-block">
        <h3>Official issue</h3>
        {current.issueBlockers.length ? <ul className="report-blockers">
          {current.issueBlockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
        </ul> : canEdit && <form className="form-stack compact" onSubmit={(event) =>
          mutation.submit(event, (fields) => save("/issue", "POST", { confirmIssue: fields.get("confirmIssue") === "on" }))}>
          <label className="report-approval"><input type="checkbox" name="confirmIssue" required />
            I approve this reviewed version for official issue.
          </label>
          <button className="button primary" disabled={busy}>Issue this report</button>
        </form>}
      </div>}
    </>}
  </Panel>;
}

function ReportSectionView({ section, assessmentPath, editable, busy, onSave }: {
  section: ReportSection;
  assessmentPath: string;
  editable: boolean;
  busy: boolean;
  onSave: FormEventHandler<HTMLFormElement>;
}) {
  return <div className="report-section">
    <h4 id="report-section" tabIndex={-1}>{section.title}</h4>
    {editable ? <form className="form-stack compact" onSubmit={onSave}>
      <label>Section narrative <textarea name="body" rows={6} maxLength={12000} defaultValue={section.body} /></label>
      <button className="button primary" disabled={busy}>Save section</button>
    </form> : <p className="assessment-narrative">{section.body}</p>}
    {section.findings.map((finding) => <article key={finding.id} className="report-finding">
      <h5>{finding.criterionReference} · {finding.title}</h5>
      {finding.priority && <p>Confirmed priority: {reviewPriorityLabels[finding.priority]}</p>}
      <p className="assessment-narrative">{finding.interpretation}</p>
      <p>Recommendation {finding.recommendationNumber}: {finding.action}</p>
      <ReportSourceList citations={finding.citations} assessmentPath={assessmentPath} />
    </article>)}
    {section.inventory && <ReportSourceList citations={section.inventory} assessmentPath={assessmentPath} />}
  </div>;
}

function ReportSourceList({ citations, assessmentPath }: {
  citations: NonNullable<ReportSection["inventory"]>;
  assessmentPath: string;
}) {
  if (!citations.length) return null;
  return <ul>{citations.map((citation) => <li key={`${citation.findingId}:${citation.chunkId}`}>
    <Link href={`/${assessmentPath}#source-${citation.findingId}-${citation.chunkId}`}>{citation.title} · {citation.sourceAnchor}</Link>
  </li>)}</ul>;
}
