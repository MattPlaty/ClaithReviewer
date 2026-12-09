import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./workspace.css";
import "./consultant-workbench.css";

export const metadata: Metadata = {
  title: "Cliath | Consultant workspace",
  description: "Client workspaces and evidence review for facilities management consultants.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en-GB"><body>{children}</body></html>;
}
