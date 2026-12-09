"use client";

import Link from "next/link";
import { assessmentModeLabels } from "../domain/assessment-catalogue.ts";
import type { ProjectAssessmentActivity } from "../domain/assessment-review.ts";
import { Panel, RequestStatus, useRemote } from "./workspace-controls.tsx";
import type { WorkspaceApi } from "./workspace-api.ts";

const assessmentDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

export function AssessmentDirectory({ request, projectPath, section }: {
  request: WorkspaceApi;
  projectPath: string;
  section: "review" | "reports";
}) {
  const result = useRemote<ProjectAssessmentActivity>(request, `${projectPath}/assessments`);
  const reports = section === "reports";
  return <Panel title={reports ? "Assessment reports" : "Human review"}>
    <RequestStatus result={result} label="saved assessments" />
    {result.data?.assessments.length === 0 && <div className="workbench-empty">
      <p>{reports ? "Complete an assessment to start a report." : "Completed assessments will appear here for review."}</p>
      <Link className="back-link" href={`/${projectPath}/assessments`}>Open assessment intake</Link>
    </div>}
    {!!result.data?.assessments.length && <ul className="assessment-records">
      {result.data.assessments.map((assessment) => {
        const assessmentUrl = `/${projectPath}/assessments/${encodeURIComponent(assessment.id)}`;
        return <li key={assessment.id}>
          <div>
            <p><strong>{assessment.title}</strong></p>
            <p className="muted">{assessment.mode && `${assessmentModeLabels[assessment.mode]} · `}
              <time dateTime={assessment.createdAt}>{assessmentDate.format(new Date(assessment.createdAt))}</time>
            </p>
          </div>
          <Link className="back-link" href={reports ? `${assessmentUrl}/report` : assessmentUrl}
            aria-label={`${reports ? "Open report for" : "Review"} ${assessment.title}`}>
            {reports ? "Open report" : "Review findings"}
          </Link>
        </li>;
      })}
    </ul>}
  </Panel>;
}
