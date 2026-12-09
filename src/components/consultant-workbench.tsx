"use client";

import Link from "next/link";
import { useId, useState } from "react";
import type { ReactNode } from "react";

// Keep the order and names of the November FM Assurance workspace destinations.
const primarySections = [
  { id: "overview", label: "Overview", route: "" },
  { id: "search", label: "Search", route: "/search" },
  { id: "assessments", label: "Intake", route: "/assessments" },
  { id: "review", label: "Review", route: "/review" },
  { id: "knowledge", label: "Knowledge", route: "/knowledge" },
  { id: "reports", label: "Reports", route: "/reports" },
  { id: "usage", label: "Usage", route: "/usage" },
] as const;

const supportingSections = [
  { id: "evidence", label: "Evidence", route: "/evidence" },
  { id: "preparation", label: "Preparation", route: "/preparation" },
] as const;

type WorkbenchDestination = (typeof primarySections)[number] | (typeof supportingSections)[number];
export type WorkbenchSection = WorkbenchDestination["id"];

export function ConsultantWorkbench({ projectPath, workspaceId, section, nestedPage, children }: {
  projectPath: string;
  workspaceId: string;
  section: WorkbenchSection;
  nestedPage: boolean;
  children: ReactNode;
}) {
  const navigationId = useId();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const activeSection = [...primarySections, ...supportingSections].find(({ id }) => id === section)?.label;

  function sectionLinks(destinations: readonly WorkbenchDestination[]) {
    return destinations.map(({ id, label, route }) => <li key={id}>
      <Link href={`/${projectPath}${route}`} aria-current={section === id ? (nestedPage ? "location" : "page") : undefined}
        onNavigate={() => setNavigationOpen(false)}>
        {label}
      </Link>
    </li>);
  }

  return <div className="consultant-workbench">
    <aside className="workbench-sidebar">
      <div className="workbench-brand">
        <div>
          <span>Consultant Workbench</span>
          <span className="workbench-active-section">{activeSection}</span>
        </div>
        <button className="workbench-navigation-toggle" type="button" aria-controls={navigationId}
          aria-expanded={navigationOpen} onClick={() => setNavigationOpen((open) => !open)}>
          {navigationOpen ? "Hide sections" : "Show sections"}
        </button>
      </div>
      <div className="workbench-navigation" id={navigationId} data-open={navigationOpen}>
        <nav aria-label="Project sections">
          <ul>{sectionLinks(primarySections)}</ul>
          <ul className="workbench-supporting-links">{sectionLinks(supportingSections)}</ul>
        </nav>
        <Link href={`/workspaces/${encodeURIComponent(workspaceId)}`} className="workbench-return">Back to client projects</Link>
      </div>
    </aside>
    <div className="project-page workbench-main">{children}</div>
  </div>;
}
