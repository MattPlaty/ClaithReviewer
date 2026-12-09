import { ProjectPage } from "../../../../../components/workspace-views.tsx";

export default async function ProjectKnowledgeRoute({ params, searchParams }: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ assessment?: string | string[] }>;
}) {
  const { projectId } = await params;
  const { assessment } = await searchParams;
  return <ProjectPage projectId={projectId} section="knowledge" assessmentId={typeof assessment === "string" ? assessment : undefined} />;
}
