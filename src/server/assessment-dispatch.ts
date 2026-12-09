import type { QueueAssessmentTask } from "./assessment-cloud-tasks.ts";
import type { Database } from "./database.ts";

type DispatchClaim =
  | { status: "deferred" }
  | { status: "claimed"; taskId: string; dispatchToken: string; generation: number };

/** Small scheduled batches keep reconciliation bounded even when the queue is unavailable. */
export async function dispatchAssessments(database: Database, enqueue: QueueAssessmentTask) {
  const counts = { enqueued: 0, retry: 0, deferred: 0, released: 0 };

  for (let item = 0; item < 12; item += 1) {
    const claim = await database.transaction(async (transaction) => {
      await transaction.query("SET LOCAL ROLE cliath_assessment_dispatcher");
      const result = await transaction.query<DispatchClaim>("SELECT * FROM cliath_claim_assessment_dispatch()");
      return result.rows[0];
    });
    if (!claim) break;
    if (claim.status === "deferred") {
      counts.deferred += 1;
      continue;
    }

    let accepted = false;
    try {
      await enqueue({ taskId: claim.taskId, generation: claim.generation });
      accepted = true;
    } catch {
      // The stored generation is retained because Cloud Tasks may have accepted the request.
    }

    const confirmed = await database.transaction(async (transaction) => {
      await transaction.query("SET LOCAL ROLE cliath_assessment_dispatcher");
      const result = await transaction.query<{ confirmed: boolean }>(
        "SELECT cliath_finish_assessment_dispatch($1, $2) AS confirmed", [claim.dispatchToken, accepted],
      );
      return result.rows[0]?.confirmed;
    });
    if (confirmed) counts[accepted ? "enqueued" : "retry"] += 1;
    else counts.released += 1;
  }

  return counts;
}
