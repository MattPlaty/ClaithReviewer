import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// These are the unchanged hashes from the existing framework importer.
// A new framework revision requires a deliberate release, not an edited seed.
export const frameworkSourceHashes = {
  "Cliath-Framework-v0.2.md":
    "7cc53d8be30b279db71ec73f02a513b62dfc677671b9d1682a5ae193ea16dd2a",
  "registers/requirements.json":
    "22ccd841c0e67b9795be1924af23478f53f776dc826c07047fad97ae826f664e",
  "registers/linked-conditions.json":
    "2ee4fccace65f910641f79672b2effe1324c80f637b4ddc9eae43777546f4744",
  "registers/decision-rule-cases.csv":
    "0a5b536ab16be40c536d7b941d779d74c0f5ee884026759c4dd56a3662962a50",
} as const;

export interface FrameworkRequirement {
  id: string;
  title: string;
  proposed_requirement: string;
  intended_outcome: string;
  [sourceField: string]: unknown;
}

export interface FrameworkCondition {
  parent_requirement: string;
  related_requirement: string;
  link_type: "minimum" | "coordination" | "tradeoff";
  condition_to_check: string;
  [sourceField: string]: unknown;
}

/** Verify original bytes before using the framework as an assessment definition. */
export async function readFramework(frameworkDirectory: string) {
  const verifiedFiles = await Promise.all(
    Object.entries(frameworkSourceHashes).map(async ([relativePath, expectedHash]) => {
      const fileBytes = await readFile(join(frameworkDirectory, relativePath));
      const actualHash = createHash("sha256").update(fileBytes).digest("hex");

      if (actualHash !== expectedHash) {
        throw new Error(`Unexpected framework source hash: ${relativePath}`);
      }

      return [relativePath, fileBytes.toString("utf8")] as const;
    }),
  );

  const fileContents = Object.fromEntries(verifiedFiles);
  const requirements = JSON.parse(
    fileContents["registers/requirements.json"],
  ) as FrameworkRequirement[];

  const conditionSources = JSON.parse(
    fileContents["registers/linked-conditions.json"],
  ) as FrameworkCondition[];

  // The original condition identifiers are derived exactly as in the old importer.
  const conditions = conditionSources.map((sourceRecord) => ({
    id: `${sourceRecord.parent_requirement}:${sourceRecord.related_requirement}:${sourceRecord.link_type}`,
    source: sourceRecord,
  }));

  const requirementIdentifiers = new Set(
    requirements.map((requirement) => requirement.id),
  );

  const conditionIdentifiers = new Set(
    conditions.map((condition) => condition.id),
  );

  const hasUnknownRelationship = conditions.some(
    ({ source }) =>
      !requirementIdentifiers.has(source.parent_requirement) ||
      !requirementIdentifiers.has(source.related_requirement),
  );

  if (
    requirements.length !== 36 ||
    requirementIdentifiers.size !== 36 ||
    conditions.length !== 82 ||
    conditionIdentifiers.size !== 82 ||
    hasUnknownRelationship
  ) {
    throw new Error("The Cliath v0.2 framework identifiers or relationships are invalid.");
  }

  return { requirements, conditions };
}
