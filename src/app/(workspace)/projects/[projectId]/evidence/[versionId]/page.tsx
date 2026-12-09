import { ProjectPage } from "../../../../../../components/workspace-views.tsx";

export default async function EvidenceExcerptRoute({ params, searchParams }: {
  params: Promise<{ projectId: string; versionId: string }>;
  searchParams: Promise<{ excerpt?: string | string[] }>;
}) {
  const { projectId, versionId } = await params;
  const { excerpt } = await searchParams;
  return <ProjectPage projectId={projectId} section="evidence"
    evidenceExcerpt={typeof excerpt === "string" ? { versionId, chunkId: excerpt } : undefined} />;
}
