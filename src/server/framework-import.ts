import { randomUUID } from "node:crypto";
import type { Database } from "./database.ts";
import { frameworkSourceHashes, readFramework } from "./framework-source.ts";

/** Run with the restricted migration/import identity, never the web login. */
export async function importFramework(database: Database, frameworkDirectory: string) {
  const framework = await readFramework(frameworkDirectory);
  const sourceManifest = JSON.stringify(frameworkSourceHashes);
  const frameworkHash = frameworkSourceHashes["Cliath-Framework-v0.2.md"];

  return database.transaction(async (databaseTransaction) => {
    // Keep repeated deployment imports from racing to publish the same release.
    await databaseTransaction.query("SELECT pg_advisory_xact_lock(20261130, 2)");

    const existingRelease = await databaseTransaction.query<{
      id: string;
      matches: boolean;
    }>(
      `SELECT id,
         (source_sha256 = $1 AND source_manifest = $2::jsonb
           AND published_at IS NOT NULL) AS matches
       FROM framework_releases WHERE name = 'Cliath' AND version = '0.2'`,
      [frameworkHash, sourceManifest],
    );

    if (existingRelease.rows[0]) {
      if (!existingRelease.rows[0].matches) {
        throw new Error("An incompatible Cliath v0.2 release already exists.");
      }

      return { releaseId: existingRelease.rows[0].id, imported: false };
    }

    const releaseId = randomUUID();

    await databaseTransaction.query(
      `INSERT INTO framework_releases (id, version, source_sha256, source_manifest)
       VALUES ($1, '0.2', $2, $3::jsonb)`,
      [releaseId, frameworkHash, sourceManifest],
    );

    for (const [requirementIndex, requirement] of framework.requirements.entries()) {
      await databaseTransaction.query(
        `INSERT INTO requirements (
           framework_release_id, id, ordinal, title, rule_text,
           required_outcomes, source_record
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
        [
          releaseId,
          requirement.id,
          requirementIndex + 1,
          requirement.title,
          requirement.proposed_requirement,
          JSON.stringify([requirement.intended_outcome]),
          JSON.stringify(requirement),
        ],
      );
    }

    for (const condition of framework.conditions) {
      await databaseTransaction.query(
        `INSERT INTO linked_condition_definitions (
           framework_release_id, id, requirement_id, related_requirement_id,
           kind, definition, source_record
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          releaseId,
          condition.id,
          condition.source.parent_requirement,
          condition.source.related_requirement,
          condition.source.link_type,
          condition.source.condition_to_check,
          JSON.stringify(condition.source),
        ],
      );
    }

    await databaseTransaction.query(
      "UPDATE framework_releases SET published_at = now() WHERE id = $1",
      [releaseId],
    );

    return { releaseId, imported: true };
  });
}
