"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { assessmentReviewLabels, candidateReviewLabels } from "../domain/assessment-review.ts";
import type { AssessmentSummary } from "../domain/assessment-review.ts";
import type { FmGuidanceAnswer } from "../domain/fm-guidance.ts";
import { maximumKnowledgeQueryLength } from "../domain/project-knowledge.ts";
import type { AssessmentKnowledge, KnowledgeLink, LibraryKnowledge, ProjectKnowledge } from "../domain/project-knowledge.ts";
import type { WorkspaceApi } from "./workspace-api.ts";
import { errorMessage, Panel, RequestStatus, useNavigatedAnchor, useRemote } from "./workspace-controls.tsx";
import { ProjectQuestionView } from "./project-question-view.tsx";

type KnowledgeScope = "library" | "assessment";

export function ProjectKnowledgeView({ request, path, initialAssessmentId, section }: {
  request: WorkspaceApi;
  path: string;
  initialAssessmentId?: string;
  section: "knowledge" | "search";
}) {
  const [scope, setScope] = useState<KnowledgeScope>(initialAssessmentId ? "assessment" : "library");
  return <div className="project-knowledge">
    <div className="knowledge-header">
      {section === "search" ? <div><h2>FM knowledge search</h2><p>Find guidance, review decisions and the evidence behind them.</p></div>
        : <div><h2>Knowledge</h2><p>Explore standards and the relationships between project evidence, findings and reports.</p></div>}
      <fieldset className="knowledge-scope">
        <legend>Search scope</legend>
        <label><input type="radio" name="knowledge-scope" checked={scope === "library"}
          onChange={() => setScope("library")} /> Standards library</label>
        <label><input type="radio" name="knowledge-scope" checked={scope === "assessment"}
          onChange={() => setScope("assessment")} /> Project assessment</label>
      </fieldset>
    </div>
    {scope === "library" ? <KnowledgeSearch request={request} path={path} scope="library" />
      : <AssessmentKnowledgeSelection request={request} path={path} initialAssessmentId={initialAssessmentId} />}
  </div>;
}

function AssessmentKnowledgeSelection({ request, path, initialAssessmentId }: {
  request: WorkspaceApi;
  path: string;
  initialAssessmentId?: string;
}) {
  const options = useRemote<{ assessments: AssessmentSummary[] }>(request, `${path}/assessments`);
  const [selection, setSelection] = useState(initialAssessmentId ?? "");
  const assessments = options.data?.assessments ?? [];
  const selected = assessments.find((item) => item.id === selection) ?? assessments[0];
  return <>
    <RequestStatus result={options} label="project assessments" />
    {options.data && !selected && <Panel title="Project assessments">
      <p>Completed assessments will appear here.</p>
      <Link className="back-link" href={`/${path}/assessments`}>Open assessments</Link>
    </Panel>}
    {selected && <div className="knowledge-assessment">
      <div className="form-stack compact"><label htmlFor="knowledge-assessment">Assessment</label>
        <select id="knowledge-assessment" value={selected.id} onChange={(event) => setSelection(event.target.value)}>
          {assessments.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </div>
      <KnowledgeSearch key={selected.id} request={request} path={path} scope="assessment" assessmentId={selected.id} />
    </div>}
  </>;
}

function KnowledgeSearch({ request, path, scope, assessmentId }: {
  request: WorkspaceApi;
  path: string;
  scope: KnowledgeScope;
  assessmentId?: string;
}) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState({ query: "" });
  const [remote, setRemote] = useState<{
    search: typeof submitted; data?: ProjectKnowledge; loading: boolean; error?: string;
  }>({ search: submitted, loading: true });

  useEffect(() => {
    const controller = new AbortController();
    request<ProjectKnowledge>(`${path}/knowledge`, {
      method: "POST", body: { scope, assessmentId, query: submitted.query }, signal: controller.signal,
    }).then((data) => {
      if (!controller.signal.aborted) setRemote({ search: submitted, data, loading: false });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setRemote({ search: submitted, loading: false, error: errorMessage(error) });
    });
    return () => controller.abort();
  }, [request, path, scope, assessmentId, submitted]);

  const current = remote.search === submitted ? remote : { search: submitted, loading: true };
  function search(text: string) {
    setQuery(text);
    setSubmitted({ query: text.trim() });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    search(query);
  }

  return <div className="knowledge-search">
    <form className="form-stack compact knowledge-query" onSubmit={submit} role="search">
      <label>{scope === "library" ? "Search standards and requirements" : "Search this assessment"}
        <input type="search" value={query} maxLength={maximumKnowledgeQueryLength} onChange={(event) => setQuery(event.target.value)}
          placeholder={scope === "library" ? "How do ISO 41001 and ISO 19650 work together?" : "F-001, reviewer or document text"} />
      </label>
      <button className="button primary">Search</button>
      {submitted.query && <button type="button" className="button secondary" onClick={() => search("")}>Clear search</button>}
    </form>
    <ProjectQuestionView request={request} path={path} assessmentId={assessmentId} />
    <RequestStatus result={{ ...current, reload: () => search(submitted.query) }} label="knowledge records" />
    {current.data?.guidance && (current.data.scope === "library" || current.data.guidance.requiresAssessment) &&
      <GuidanceAnswer answer={current.data.guidance} assessmentPath={scope === "library" ? `/${path}/assessments` : undefined} />}
    {current.data?.scope === "library" && <LibraryResults library={current.data} query={submitted.query} onSearch={search} />}
    {current.data?.scope === "assessment" && (submitted.query
      ? <AssessmentSearchResults knowledge={current.data} query={submitted.query} />
      : <AssessmentEvidenceMap knowledge={current.data} />)}
    {current.data?.scope === "assessment" && current.data.guidance && !current.data.guidance.requiresAssessment &&
      <GuidanceAnswer answer={current.data.guidance} />}
  </div>;
}

function GuidanceAnswer({ answer, assessmentPath }: { answer: FmGuidanceAnswer; assessmentPath?: string }) {
  return <div className="knowledge-guidance">
    <Panel title={answer.title}>
      <p className="knowledge-intro">{answer.summary}</p>
      <h3>What to check</h3>
      <ol>{answer.checks.map((check) => <li key={check}>{check}</li>)}</ol>
      {answer.sources.length > 0 && <ul className="knowledge-guidance-sources" aria-label="Guidance sources">
        {answer.sources.map((source) => <li key={source.href}>
          <a href={source.href} target="_blank" rel="noreferrer">{source.label}</a>
        </li>)}
      </ul>}
      {answer.requiresAssessment && assessmentPath &&
        <Link className="back-link" href={assessmentPath}>Open project assessments</Link>}
    </Panel>
  </div>;
}

function LibraryResults({ library, query, onSearch }: {
  library: LibraryKnowledge;
  query: string;
  onSearch: (text: string) => void;
}) {
  const count = library.standards.length + library.requirements.length;
  useNavigatedAnchor(true);
  return <div className="knowledge-results" key={query}>
    {query && <p className="muted" role="status">{count ? `${count} ${count === 1 ? "record" : "records"} for “${query}”`
      : library.guidance ? "No additional library records matched the search."
      : `No matches for “${query}”. Try a standard number, requirement ID or subject.`}</p>}
    {!!library.standards.length && <Panel title="FM standards guidance">
      <p className="muted knowledge-intro">Consultant notes on how to use each standard. Follow the publisher link for the standard and its edition.</p>
      <div className="knowledge-library-grid">{library.standards.map((standard) => <article key={standard.id}>
        <p className="eyebrow">{standard.id}</p>
        <h3>{standard.title}</h3>
        <p>{standard.summary}</p>
        <p><strong>Evidence to look for</strong> {standard.evidence}</p>
        <div className="knowledge-related" aria-label={`Related to ${standard.id}`}>{standard.related.map((related) =>
          <button key={related} type="button" className="text-button" onClick={() => onSearch(related)}>{related}</button>)}</div>
        <a className="back-link" href={standard.sourceUrl} target="_blank" rel="noreferrer">Publisher record for {standard.id}</a>
      </article>)}</div>
    </Panel>}
    {library.framework && !!library.requirements.length && <Panel title={`${library.framework.name} framework ${library.framework.version}`}>
      <p className="muted knowledge-intro">The published Cliath requirements assigned to this project.</p>
      {library.requirements.map((item) => <details className="assessment-source" key={item.id} id={`framework-requirement-${item.id}`}
        open={library.requirements.length === 1 || undefined}>
        <summary>{item.id} · {item.title}</summary>
        <p>{item.ruleText}</p>
        {item.evidence && <p><strong>Starting evidence</strong> {item.evidence}</p>}
        {!!item.conditions.length && <ul>{item.conditions.map((condition) => <li key={condition.id}>
          <button type="button" className="text-button" onClick={() => onSearch(condition.relatedRequirementId)}>
            {condition.relatedRequirementId}</button> · {condition.definition}
        </li>)}</ul>}
      </details>)}
    </Panel>}
  </div>;
}

function LinkList({ links }: { links: KnowledgeLink[] }) {
  return <ul className="knowledge-links">{links.map((link) => <li key={link.href}>
    <Link href={link.href}>{link.label}</Link>
  </li>)}</ul>;
}

const knowledgeMatchLabels = { overview: "Assessment", finding: "Finding", report: "Report", evidence: "Evidence" };

function AssessmentSearchResults({ knowledge, query }: { knowledge: AssessmentKnowledge; query: string }) {
  return <Panel title={`Matches in ${knowledge.assessment.title}`}>
    <p role="status" className="muted knowledge-intro">{knowledge.matches.length
      ? `Showing ${knowledge.matches.length} ${knowledge.matches.length === 1 ? "match" : "matches"} for “${query}”.`
      : `No matches for “${query}”. Try a finding reference, evidence term or report heading.`}</p>
    <ol className="knowledge-matches">{knowledge.matches.map((match) => <li key={`${match.kind}:${match.id}`}>
      <p className="eyebrow">{knowledgeMatchLabels[match.kind]}</p>
      <h3><Link href={match.href}>{match.title}</Link></h3>
      {match.metadata && <p className="muted">{match.metadata}</p>}
      {match.excerpt && <p>{match.excerpt}</p>}
      {match.sources && <LinkList links={match.sources} />}
    </li>)}</ol>
  </Panel>;
}

function AssessmentEvidenceMap({ knowledge }: { knowledge: AssessmentKnowledge }) {
  return <Panel title="Assessment evidence map">
    <div className="knowledge-map-heading">
      <div><h3><Link href={knowledge.assessment.href}>{knowledge.assessment.title}</Link></h3>
        {!!knowledge.assessment.standards.length && <p>{knowledge.assessment.standards.join(" · ")}</p>}</div>
      {knowledge.report && <Link className="back-link" href={knowledge.report.href}>{knowledge.report.label}</Link>}
    </div>
    {!knowledge.findings.length && <p className="muted">This assessment has no findings.</p>}
    <ol className="knowledge-map">{knowledge.findings.map((finding) => <li key={finding.id}>
      <div>
        <p className="eyebrow">{[finding.reference, finding.standard, finding.criterionReference].filter(Boolean).join(" · ")}</p>
        <h3><Link href={finding.href}>{finding.title}</Link></h3>
      </div>
      <div>
        <p className="muted">{finding.review
          ? (finding.candidate ? candidateReviewLabels : assessmentReviewLabels)[finding.review.decision]
          : "Awaiting review"}</p>
        {finding.review && <p>{finding.review.name} · <time dateTime={finding.review.date}>{finding.review.date}</time></p>}
      </div>
      <div><p className="muted">Cited evidence</p>
        {!!finding.sources.length && <LinkList links={finding.sources} />}
        {!finding.evidenceCurrent && <p>Some cited evidence is unavailable.</p>}
        {finding.evidenceCurrent && !finding.sources.length && <p>No source cited.</p>}
      </div>
    </li>)}</ol>
  </Panel>;
}
