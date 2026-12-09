"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { maximumKnowledgeQueryLength } from "../domain/project-knowledge.ts";
import type { ProjectQuestionDetail, ProjectQuestionSummary } from "../domain/project-questions.ts";
import type { WorkspaceApi } from "./workspace-api.ts";
import { RequestStatus, useMutation, useRemote } from "./workspace-controls.tsx";

export function ProjectQuestionView({ request, path, assessmentId }: {
  request: WorkspaceApi;
  path: string;
  assessmentId?: string;
}) {
  const endpoint = `${path}/questions`;
  const scopeQuery = assessmentId ? `?assessmentId=${encodeURIComponent(assessmentId)}` : "";
  const options = useRemote<{ enabled: boolean; questions: ProjectQuestionSummary[] }>(request, `${endpoint}${scopeQuery}`);
  const pendingKey = useRef<{ question: string; key: string } | null>(null);
  const [selectedQuestion, setSelectedQuestion] = useState("");
  const mutation = useMutation();
  const available = options.data;

  async function ask(fields: FormData) {
    const question = String(fields.get("question") ?? "").trim();
    if (pendingKey.current?.question !== question) pendingKey.current = { question, key: crypto.randomUUID() };
    const requested = await request<{ id: string }>(endpoint, {
      method: "POST", idempotencyKey: pendingKey.current.key,
      body: { question, scope: assessmentId ? "assessment" : "library", assessmentId },
    });
    pendingKey.current = null;
    setSelectedQuestion(requested.id);
    options.reload();
  }

  if (options.error) return <RequestStatus result={options} label="project questions" />;
  if (!available || (!available.enabled && available.questions.length === 0)) return null;
  return <details className="panel question-panel">
    <summary>Ask the project agent</summary>
    {available.enabled && <form className="form-stack compact question-form" onSubmit={(event) => mutation.submit(event, ask)}>
      <p className="muted">{assessmentId
        ? "Send your question with relevant records from this assessment and the FM library."
        : "Send your question with FM library guidance. Project evidence stays outside this search."}</p>
      <label>Question<textarea name="question" rows={3} required minLength={4} maxLength={maximumKnowledgeQueryLength} disabled={mutation.busy} /></label>
      <button className="button primary" disabled={mutation.busy}>{mutation.busy ? "Sending question…" : "Ask the agent"}</button>
      {mutation.error && <p className="notice error" role="alert">{mutation.error}</p>}
    </form>}

    {available.questions.length > 0 && <div className="form-stack compact">
      <label htmlFor="previous-project-questions">Previous questions</label>
      <select id="previous-project-questions" value={selectedQuestion} onChange={(event) => setSelectedQuestion(event.target.value)}>
        <option value="">Choose a question</option>
        {available.questions.map((question) => <option key={question.id} value={question.id}>{question.question}</option>)}
      </select>
    </div>}
    {selectedQuestion && <QuestionAnswer key={selectedQuestion} request={request} path={`${endpoint}/${encodeURIComponent(selectedQuestion)}`} />}
  </details>;
}

function QuestionAnswer({ request, path }: { request: WorkspaceApi; path: string }) {
  const result = useRemote<ProjectQuestionDetail>(request, path);
  const question = result.data;
  const active = question && ["pending_dispatch", "queued", "running"].includes(question.state);
  const reload = result.reload;
  useEffect(() => {
    if (!active || result.loading || result.error) return;
    const timer = window.setTimeout(reload, 4000);
    return () => window.clearTimeout(timer);
  }, [active, reload, result.error, result.loading]);

  return <div className="question-answer">
    <RequestStatus result={result} label="question status" />
    {question && <>
      <h3>{question.question}</h3>
      {active && <p role="status" className="muted">{question.state === "running" ? "The agent is working on your question." : "Question queued."}</p>}
      {question.sourcesChanged && <p className="notice" role="status">The assessment or its sources changed. Submit a fresh question to use the current records.</p>}
      {!question.sourcesChanged && question.state === "cancelled" && <p role="status">This question was cancelled.</p>}
      {question.state === "failed" && <p className="notice" role="status">The agent could not complete this question. You can submit it again.</p>}
      {question.answer && <>
        <p className="muted">{question.answer.status === "answered" ? "Draft answer for consultant review" : "More evidence or a clearer question is needed"}</p>
        {question.answer.sections.map((section, index) => <div className="question-answer-section" key={index}>
          <p className="assessment-narrative">{section.text}</p>
          {section.sources.length > 0 && <ul className="knowledge-links" aria-label="Sources for this part of the answer">
            {section.sources.map((source) => <li key={source.href}>
              {source.href.startsWith("/") ? <Link href={source.href}>{source.title}</Link>
                : <a href={source.href} target="_blank" rel="noreferrer">{source.title}</a>}
            </li>)}
          </ul>}
        </div>)}
      </>}
    </>}
  </div>;
}
