import { cliathGuideName } from "./assessment-catalogue.ts";

export const cliathGuide: FmStandardGuide = {
  id: cliathGuideName,
  title: "Evidence and interactions",
  summary: "Use the provisional guide to define the claim and scope, follow the material conditions and test whether the evidence supports the outcome.",
  evidence: "Look for the records that define the assessment scope, show implementation and outcomes, and document exceptions, linked conditions and the reviewer’s decision.",
  sourceUrl: "https://github.com/MattPlaty/ClaithReviewer/blob/56b9ed6bd7538dc2c5010b6a33b44185113223816bb13dd4b07ebd20e2821c90/framework/Cliath-Evidence-and-Interactions-Guide-v0.2.md",
  related: [],
};

export interface FmStandardGuide {
  id: string;
  title: string;
  summary: string;
  evidence: string;
  sourceUrl: string;
  related: string[];
}
