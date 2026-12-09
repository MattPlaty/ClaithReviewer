"use client";

import Link from "next/link";
import { useState } from "react";
import { assessmentModeLabels } from "../domain/assessment-catalogue.ts";
import { projectUsagePeriods } from "../domain/project-usage.ts";
import type { ProjectUsage, ProjectUsagePeriod, UsageTaskState } from "../domain/project-usage.ts";
import type { EvidenceVersionState } from "../domain/project-evidence.ts";
import type { WorkspaceApi } from "./workspace-api.ts";
import { Panel, RequestStatus, useRemote } from "./workspace-controls.tsx";

const workflowLabels = { ...assessmentModeLabels, "evidence-review": "Evidence review", "project-question": "Project question" };
const taskLabels: Record<UsageTaskState, string> = {
  pending_dispatch: "Awaiting dispatch", queued: "Queued", running: "Running", succeeded: "Completed", failed: "Failed", cancelled: "Cancelled",
};
const processingLabels: Record<EvidenceVersionState, string> = {
  unscanned: "Awaiting scan", extracting: "Extracting text", ready: "Ready", quarantined: "Quarantined", failed: "Needs attention", withdrawn: "Withdrawn",
};

const numberFormat = new Intl.NumberFormat("en-GB");
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const timestampFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function formatTokens(value: string | null) {
  return value === null ? "Unreported" : numberFormat.format(BigInt(value));
}

function formatCost(value: string) {
  const [pounds, fraction = ""] = value.split(".");
  return `£${numberFormat.format(BigInt(pounds))}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
}

export function ProjectUsageView({ request, path }: { request: WorkspaceApi; path: string }) {
  const [days, setDays] = useState<ProjectUsagePeriod>(30);
  return <div className="project-usage">
    <div className="usage-heading">
      <div><h2>Project usage</h2><p>Evidence processing, assessment requests and recorded model usage.</p></div>
      <fieldset className="usage-period">
        <legend>Reporting period</legend>
        {projectUsagePeriods.map((period) => <label key={period}>
          <input type="radio" name="usage-period" checked={days === period} onChange={() => setDays(period)} />{period} days
        </label>)}
      </fieldset>
    </div>
    <UsageResults key={days} request={request} path={path} days={days} />
  </div>;
}

function UsageResults({ request, path, days }: { request: WorkspaceApi; path: string; days: ProjectUsagePeriod }) {
  const result = useRemote<ProjectUsage>(request, `${path}/usage?days=${days}`);
  const usage = result.data;
  return <>
    <div className="usage-period-line">
      {usage && <p className="muted" role="status">{dateFormat.format(new Date(usage.fromDate))} to {dateFormat.format(new Date(usage.toDate))} · UTC</p>}
      <button type="button" className="button secondary" onClick={result.reload} disabled={result.loading}>Refresh usage</button>
    </div>
    <RequestStatus result={result} label="project usage" />
    {usage && <>
      <UsageMetrics usage={usage} />
      <div className="usage-operational-grid">
        <EvidenceProcessing usage={usage} path={path} />
        <RequestPipeline usage={usage} path={path} />
      </div>
      <DailyModelUsage days={usage.daily} />
      <UsageDetails usage={usage} />
    </>}
  </>;
}

function UsageMetrics({ usage }: { usage: ProjectUsage }) {
  const requestTotal = usage.requests.reduce((sum, entry) => sum + entry.count, 0);
  return <dl className="usage-metrics">
    <div><dt>Requests created</dt><dd>{numberFormat.format(requestTotal)}</dd></div>
    <div><dt>Recorded model tokens</dt><dd>{formatTokens(usage.totals.tokens)}</dd></div>
    <div><dt>Recorded model cost</dt><dd>{formatCost(usage.totals.costGbp)}</dd></div>
    <div><dt>Tokens currently reserved</dt><dd>{formatTokens(usage.heldReservations.tokens)}</dd>
      <dd className="usage-metric-detail">{formatCost(usage.heldReservations.costGbp)} held across {usage.heldReservations.tasks} active requests</dd></div>
  </dl>;
}

function EvidenceProcessing({ usage, path }: { usage: ProjectUsage; path: string }) {
  const states = new Map(usage.evidence.map((entry) => [entry.state, entry.count]));
  return <Panel title="Evidence processing now">
    <p className="muted usage-context">Latest saved version of each file.</p>
    <dl className="usage-count-list">
      {Object.entries(processingLabels).map(([state, label]) => <div key={state}>
        <dt>{label}</dt><dd>{states.get(state as EvidenceVersionState) ?? 0}</dd>
      </div>)}
    </dl>
    <Link className="back-link" href={`/${path}/evidence`}>Open evidence files</Link>
  </Panel>;
}

function RequestPipeline({ usage, path }: { usage: ProjectUsage; path: string }) {
  const requests = new Map(usage.requests.map((entry) => [entry.state, entry.count]));
  return <Panel title="Request status">
    <p className="muted usage-context">Current status of requests created within the reporting period.</p>
    <dl className="usage-count-list">
      {Object.entries(taskLabels).map(([state, label]) => <div key={state}>
        <dt>{label}</dt><dd>{requests.get(state as UsageTaskState) ?? 0}</dd>
      </div>)}
    </dl>
    <Link className="back-link" href={`/${path}/assessments`}>Open assessments</Link>
  </Panel>;
}

function DailyModelUsage({ days }: { days: ProjectUsage["daily"] }) {
  const maximum = days.reduce((max, entry) => BigInt(entry.tokens) > max ? BigInt(entry.tokens) : max, 1n);
  return <Panel title="Tokens by day">
    {!days.length ? <p className="usage-context">No model receipts were recorded in this period.</p> : <>
      <p className="muted usage-context">Up to 14 days with a recorded model receipt.</p>
      <ul className="usage-daily-chart">{days.map((entry) => {
        const barPercent = Number(BigInt(entry.tokens) * 1000n / maximum) / 10;
        return <li key={entry.date}>
          <time dateTime={entry.date}>{dateFormat.format(new Date(entry.date))}</time>
          <span className="usage-bar" aria-hidden="true"><span style={{ width: `${barPercent}%` }} /></span>
          <strong>{formatTokens(entry.tokens)}<span className="sr-only"> tokens</span></strong>
        </li>;
      })}</ul>
    </>}
  </Panel>;
}

function UsageDetails({ usage }: { usage: ProjectUsage }) {
  return <>
    <Panel title="Usage by workflow">
      {usage.byWorkflow.length === 0 ? <p className="usage-context">There were no requests or receipts in this period.</p> :
        <div className="usage-table-scroll" tabIndex={0} role="region" aria-label="Usage by workflow table"><table>
          <thead><tr><th scope="col">Workflow</th><th scope="col">Requests</th><th scope="col">Receipts</th>
            <th scope="col">Tokens</th><th scope="col">Cost</th></tr></thead>
          <tbody>{usage.byWorkflow.map((row) => <tr key={row.workflow}>
            <th scope="row">{workflowLabels[row.workflow]}</th><td>{row.requests}</td><td>{row.receipts}</td>
            <td>{formatTokens(row.tokens)}</td><td>{formatCost(row.costGbp)}</td>
          </tr>)}</tbody>
        </table></div>}
    </Panel>
    <Panel title="Usage by model">
      {usage.byModel.length === 0 ? <p className="usage-context">Model usage appears when the agent returns a receipt.</p> : <>
        <p className="muted usage-context">Input, output, cached and reasoning counts include only values reported by the provider.</p>
        <div className="usage-table-scroll" tabIndex={0} role="region" aria-label="Usage by model table"><table>
          <thead><tr><th scope="col">Model</th><th scope="col">Receipts</th><th scope="col">Tokens</th><th scope="col">Input</th>
            <th scope="col">Output</th><th scope="col">Cached input</th><th scope="col">Reasoning</th><th scope="col">Cost</th></tr></thead>
          <tbody>{usage.byModel.map((row) => <tr key={row.modelId ?? "unreported model"}>
            <th scope="row">{row.modelId ?? "Unreported model"}</th><td>{row.receipts}</td><td>{formatTokens(row.tokens)}</td>
            <td>{formatTokens(row.inputTokens)}</td><td>{formatTokens(row.outputTokens)}</td><td>{formatTokens(row.cachedInputTokens)}</td>
            <td>{formatTokens(row.reasoningTokens)}</td><td>{formatCost(row.costGbp)}</td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </Panel>
    {usage.recent.length > 0 && <Panel title="Recent model receipts">
      <div className="usage-table-scroll" tabIndex={0} role="region" aria-label="Recent model receipts table"><table>
        <thead><tr><th scope="col">Recorded (UTC)</th><th scope="col">Workflow</th><th scope="col">Model</th>
          <th scope="col">Tokens</th><th scope="col">Cost</th><th scope="col">Request status</th></tr></thead>
        <tbody>{usage.recent.map((entry) => <tr key={entry.id}>
          <td><time dateTime={entry.occurredAt}>{timestampFormat.format(new Date(entry.occurredAt))}</time></td>
          <td>{workflowLabels[entry.workflow]}</td><td>{entry.modelId ?? "Unreported model"}</td><td>{formatTokens(entry.tokens)}</td>
          <td>{formatCost(entry.costGbp)}</td><td>{taskLabels[entry.state]}</td>
        </tr>)}</tbody>
      </table></div>
    </Panel>}
  </>;
}
