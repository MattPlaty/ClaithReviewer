"use client";

import Link from "next/link";
import type { ProjectAssessmentActivity } from "../domain/assessment-review.ts";
import type { ProjectEvidenceVersion } from "../domain/project-evidence.ts";
import { RequestStatus, useRemote } from "./workspace-controls.tsx";
import type { ProjectDetail, WorkspaceApi } from "./workspace-api.ts";

export function ProjectWorkbench({ request, path, project }: {
  request: WorkspaceApi;
  path: string;
  project: ProjectDetail;
}) {
  const evidence = useRemote<{ files: ProjectEvidenceVersion[] }>(request, `${path}/evidence`);
  const activity = useRemote<ProjectAssessmentActivity>(request, `${path}/assessments`);
  const files = evidence.data?.files.filter((file) => file.latest && file.state !== "withdrawn");
  const readyCount = files?.filter((file) => file.state === "ready").length;
  const pendingCount = files?.filter((file) => file.state === "unscanned" || file.state === "extracting").length;
  const activeCount = activity.data?.requests.filter((item) => item.state === "pending_dispatch" ||
    item.state === "queued" || item.state === "running").length;
  const latestAssessment = activity.data?.assessments[0];
  const assessmentsUrl = `/${path}/assessments`;
  const reviewUrl = latestAssessment && `${assessmentsUrl}/${encodeURIComponent(latestAssessment.id)}`;

  return <section className="project-workbench" aria-labelledby="project-workbench-heading">
    <div className="workbench-scope">
      <div>
        <h2 id="project-workbench-heading">Assessment workbench</h2>
        <h3>Project scope</h3>
        <p className="project-scope">{project.scopeDescription || "No assessment scope has been recorded."}</p>
      </div>
      <p className="workbench-state">{project.state === "open" ? "Open" : `${project.state === "closed" ? "Closed" : "Archived"} · Read only`}</p>
    </div>
    <ul className="workbench-workflow">
      <li>
        <h3>Evidence</h3>
        <RequestStatus result={evidence} label="evidence status" />
        {readyCount !== undefined && <p className="muted"><strong>{readyCount}</strong> {readyCount === 1 ? "file" : "files"} ready
          {pendingCount ? ` · ${pendingCount} processing` : ""}</p>}
        <Link className="back-link" href={`/${path}/evidence`}>{project.state === "open" ? "Manage evidence" : "View evidence"}</Link>
      </li>
      <li>
        <h3>Assessments</h3>
        <RequestStatus result={activity} label="assessment status" />
        {activity.data && <p className="muted"><strong>{activity.data.assessments.length}</strong> saved
          {activeCount ? ` · ${activeCount} in progress` : ""}</p>}
        <Link className="back-link" href={assessmentsUrl}>Open assessments</Link>
      </li>
      <li>
        <h3>Review and reports</h3>
        {latestAssessment && reviewUrl ? <>
          <p>{latestAssessment.title}</p>
          <div className="workbench-links">
            <Link className="back-link" href={reviewUrl}>Open latest findings</Link>
            <Link className="back-link" href={`${reviewUrl}/report`}>Open its report</Link>
          </div>
        </> : activity.data && <p className="muted">Available after an assessment completes.</p>}
      </li>
    </ul>
  </section>;
}
