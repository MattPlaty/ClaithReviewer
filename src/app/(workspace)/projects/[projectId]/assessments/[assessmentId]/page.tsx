import { ProjectPage } from "../../../../../../components/workspace-views.tsx";

export default async function AssessmentRoute({ params }: {
  params: Promise<{ projectId: string; assessmentId: string }>;
}) {
  const { projectId, assessmentId } = await params;
  return <ProjectPage projectId={projectId} section="assessments" assessmentId={assessmentId} />;
}
