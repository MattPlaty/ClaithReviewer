import { ProjectPage } from "../../../../../components/workspace-views.tsx";

export default async function ProjectEvidenceRoute({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <ProjectPage projectId={projectId} section="evidence" />;
}
