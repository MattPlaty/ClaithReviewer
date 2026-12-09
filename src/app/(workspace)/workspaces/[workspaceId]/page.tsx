import { WorkspaceOverview } from "../../../../components/workspace-views.tsx";

export default async function ClientWorkspacePage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  return <WorkspaceOverview workspaceId={workspaceId} />;
}
