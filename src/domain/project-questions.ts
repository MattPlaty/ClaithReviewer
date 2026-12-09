export type ProjectQuestionScope = { questionScope: "library" } | { questionScope: "assessment"; assessmentId: string };

export interface ProjectQuestionSummary {
  id: string;
  question: string;
  state: "pending_dispatch" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
  createdAt: string;
}

export interface ProjectQuestionAnswer {
  status: "answered" | "insufficient_sources";
  sections: { text: string; sources: { title: string; href: string }[] }[];
}

export interface ProjectQuestionDetail extends ProjectQuestionSummary {
  answer: ProjectQuestionAnswer | null;
  sourcesChanged: boolean;
}
