import type { ReactNode } from "react";
import { WorkspaceApp } from "../../components/workspace-app.tsx";

export const dynamic = "force-dynamic";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  const apiKey = process.env.CLIATH_FIREBASE_WEB_API_KEY?.trim();
  const projectId = process.env.CLIATH_IDENTITY_PROJECT?.trim();
  const tenantId = process.env.CLIATH_IDENTITY_TENANT?.trim();
  const configuration = apiKey && projectId && tenantId && process.env.CLIATH_API_ENABLED === "true"
    ? { apiKey, projectId, tenantId }
    : null;

  return <WorkspaceApp configuration={configuration}>{children}</WorkspaceApp>;
}
