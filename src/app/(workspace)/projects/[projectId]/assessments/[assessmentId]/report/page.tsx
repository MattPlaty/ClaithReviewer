import { ProjectPage } from "../../../../../../../components/workspace-views.tsx";

export default async function AssessmentReportRoute({ params, searchParams }: {
  params: Promise<{ projectId: string; assessmentId: string }>;
  searchParams: Promise<{ version?: string | string[]; section?: string | string[] }>;
}) {
  const { projectId, assessmentId } = await params;
  const { version, section } = await searchParams;
  const reportVersion = typeof version === "string" ? version : undefined;
  const reportSection = typeof section === "string" && /^[1-9]\d?$/.test(section) ? Number(section) - 1 : 0;
  return <ProjectPage projectId={projectId} section="assessments" assessmentId={assessmentId} assessmentReport
    reportVersion={reportVersion} reportSection={reportSection} />;
}
