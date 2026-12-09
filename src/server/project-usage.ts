import { projectUsagePeriods } from "../domain/project-usage.ts";
import type { ProjectUsage } from "../domain/project-usage.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError } from "./application-error.ts";
import type { Database } from "./database.ts";
import { readProject } from "./project-service.ts";
import { requireIdentifier } from "./validation.ts";

export async function readProjectUsage(database: Database, identity: VerifiedIdentity, projectIdentifier: string,
  requestedDays: string | null): Promise<ProjectUsage> {
  const projectId = requireIdentifier(projectIdentifier);
  const days = requestedDays === null ? 30 : projectUsagePeriods.find((period) => String(period) === requestedDays);
  if (days === undefined) throw new ApplicationError(400, "invalid_usage_period", "Choose 7, 30 or 90 days.");

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    const usage = await transaction.query<Omit<ProjectUsage, "days" | "evidence">>(usageSummary, [account.accountId, projectId, days]);
    const evidence = await transaction.query<ProjectUsage["evidence"][number]>(
      `SELECT state, count(*)::integer AS count
       FROM (
           SELECT DISTINCT ON (document_id) state
           FROM evidence_versions WHERE consultant_id = $1 AND project_id = $2
           ORDER BY document_id, version DESC
       ) AS latest GROUP BY state`, [account.accountId, projectId],
    );
    return { ...usage.rows[0], days, evidence: evidence.rows };
  }, projectId);
}

// Calendar dates are explicit UTC. A receipt is dated when recorded, even when
// its task was requested in an earlier period. Active holds are current state.
const usageSummary = `
    WITH reporting_dates AS (
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS today
    ), reporting_window AS (
        SELECT today - ($3::integer - 1) AS from_date, today AS to_date,
            ((today - ($3::integer - 1))::timestamp AT TIME ZONE 'UTC') AS starts_at,
            ((today + 1)::timestamp AT TIME ZONE 'UTC') AS ends_at
        FROM reporting_dates
    ), tasks AS NOT MATERIALIZED (
        SELECT id, state, created_at,
            CASE WHEN input -> 'assessment' ->> 'mode' IN ('baseline', 'targeted', 'discovery')
                THEN input -> 'assessment' ->> 'mode'
                WHEN task_type = 'project_question' THEN 'project-question'
                ELSE 'evidence-review' END AS workflow
        FROM agent_tasks WHERE consultant_id = $1 AND project_id = $2
    ), requested AS (
        SELECT task.* FROM tasks AS task CROSS JOIN reporting_window AS period
        WHERE task.created_at >= period.starts_at AND task.created_at < period.ends_at
    ), receipts AS MATERIALIZED (
        SELECT event.id, event.occurred_at, event.model_id, event.tokens, event.cost_gbp, event.input_tokens,
            event.output_tokens, event.cached_input_tokens, event.reasoning_tokens, task.workflow, task.state
        FROM usage_events AS event JOIN tasks AS task ON task.id = event.task_id
        CROSS JOIN reporting_window AS period
        WHERE event.consultant_id = $1 AND event.project_id = $2 AND event.kind = 'consumed'
            AND event.occurred_at >= period.starts_at AND event.occurred_at < period.ends_at
    ), task_states AS (
        SELECT state, count(*)::integer AS count FROM requested GROUP BY state
    ), totals AS (
        SELECT count(*)::integer AS receipts, coalesce(sum(tokens), 0)::text AS tokens,
            coalesce(sum(cost_gbp), 0)::text AS "costGbp", sum(input_tokens)::text AS "inputTokens",
            sum(output_tokens)::text AS "outputTokens", sum(cached_input_tokens)::text AS "cachedInputTokens",
            sum(reasoning_tokens)::text AS "reasoningTokens"
        FROM receipts
    ), held AS (
        SELECT count(*)::integer AS tasks, coalesce(sum(reservation.tokens), 0)::text AS tokens,
            coalesce(sum(reservation.cost_gbp), 0)::text AS "costGbp"
        FROM usage_events AS reservation JOIN tasks AS task ON task.id = reservation.task_id
        WHERE reservation.consultant_id = $1 AND reservation.project_id = $2 AND reservation.kind = 'reserved'
            AND task.state IN ('pending_dispatch', 'queued', 'running')
            AND NOT EXISTS (
                SELECT 1 FROM usage_events AS release
                WHERE release.task_id = reservation.task_id AND release.kind = 'released'
            )
    ), daily_tokens AS (
        SELECT (occurred_at AT TIME ZONE 'UTC')::date AS date, sum(tokens)::text AS tokens
        FROM receipts GROUP BY 1 ORDER BY date DESC LIMIT 14
    ), workflow_requests AS (
        SELECT workflow, count(*)::integer AS requests FROM requested GROUP BY workflow
    ), workflow_receipts AS (
        SELECT workflow, count(*)::integer AS receipts, sum(tokens) AS tokens, sum(cost_gbp) AS cost_gbp
        FROM receipts GROUP BY workflow
    ), workflows AS (
        SELECT workflow, coalesce(request.requests, 0) AS requests, coalesce(receipt.receipts, 0) AS receipts,
            coalesce(receipt.tokens, 0)::text AS tokens, coalesce(receipt.cost_gbp, 0)::text AS "costGbp"
        FROM workflow_requests AS request FULL JOIN workflow_receipts AS receipt USING (workflow)
    ), models AS (
        SELECT model_id AS "modelId", count(*)::integer AS receipts, sum(tokens)::text AS tokens,
            sum(cost_gbp)::text AS "costGbp", sum(input_tokens)::text AS "inputTokens", sum(output_tokens)::text AS "outputTokens",
            sum(cached_input_tokens)::text AS "cachedInputTokens", sum(reasoning_tokens)::text AS "reasoningTokens"
        FROM receipts GROUP BY model_id
    ), recent AS (
        SELECT id, occurred_at AS "occurredAt", workflow, state, model_id AS "modelId", tokens::text AS tokens,
            cost_gbp::text AS "costGbp" FROM receipts ORDER BY occurred_at DESC, id DESC LIMIT 20
    )
    SELECT period.from_date::text AS "fromDate", period.to_date::text AS "toDate",
        coalesce((SELECT jsonb_agg(to_jsonb(task_states)) FROM task_states), '[]'::jsonb) AS requests,
        (SELECT to_jsonb(totals) FROM totals) AS totals, (SELECT to_jsonb(held) FROM held) AS "heldReservations",
        coalesce((SELECT jsonb_agg(to_jsonb(daily_tokens) ORDER BY date) FROM daily_tokens), '[]'::jsonb) AS daily,
        coalesce((SELECT jsonb_agg(to_jsonb(workflows) ORDER BY workflow) FROM workflows), '[]'::jsonb) AS "byWorkflow",
        coalesce((SELECT jsonb_agg(to_jsonb(models) ORDER BY tokens::numeric DESC, "modelId") FROM models), '[]'::jsonb) AS "byModel",
        coalesce((SELECT jsonb_agg(to_jsonb(recent) ORDER BY "occurredAt" DESC, id DESC) FROM recent), '[]'::jsonb) AS recent
    FROM reporting_window AS period
`;
