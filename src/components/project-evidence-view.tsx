"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { acceptedEvidenceExtensions } from "../domain/project-evidence.ts";
import type { EvidenceProcessingOutcome, ProjectEvidenceVersion } from "../domain/project-evidence.ts";
import { errorMessage, Panel, RequestStatus, useMutation, useRemote } from "./workspace-controls.tsx";
import type { WorkspaceApi } from "./workspace-api.ts";

const evidenceStates: Record<ProjectEvidenceVersion["state"], string> = {
  unscanned: "Awaiting validation",
  extracting: "Extracting",
  ready: "Ready",
  quarantined: "Quarantined",
  failed: "Processing failed",
  withdrawn: "Withdrawn",
};

const processingMessages: Partial<Record<EvidenceProcessingOutcome, string>> = {
  needs_ocr: "Some PDF pages have no readable text. Upload a searchable copy with the same page order.",
  unreadable: "Cliath could not read this document. Check that it opens and upload a new copy.",
  limit_exceeded: "This document exceeds the processing limit. Split it into smaller files and upload again.",
  unavailable: "Processing did not finish after several attempts. Check with your Cliath administrator before uploading again.",
  quarantined: "The file did not pass the safety checks and is unavailable for review.",
  integrity_mismatch: "The saved file did not match the original upload. Replace it with a new copy.",
};

interface EvidenceMatch {
  id: string;
  evidenceVersionId: string;
  sourceAnchor: string;
  content: string;
}

export function ProjectEvidenceFiles({ request, path, editable }: {
  request: WorkspaceApi;
  path: string;
  editable: boolean;
}) {
  const evidence = useRemote<{ files: ProjectEvidenceVersion[]; uploadsEnabled: boolean }>(request, path);
  const upload = useMutation();
  const search = useMutation();
  const requestId = useRef<string | null>(null);
  const [replacing, setReplacing] = useState<ProjectEvidenceVersion | null>(null);
  const [reading, setReading] = useState<{ fileId: string; anchor?: string } | null>(null);
  const [message, setMessage] = useState("");
  const [matches, setMatches] = useState<EvidenceMatch[] | null>(null);
  const [query, setQuery] = useState("");
  const options = evidence.data;
  const uploadForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (replacing) uploadForm.current?.querySelector("input")?.focus();
  }, [replacing]);

  function refreshFiles() {
    setReading(null);
    setMatches(null);
    evidence.reload();
  }

  function selectReplacement(file: ProjectEvidenceVersion | null) {
    requestId.current = null;
    setReplacing(file);
  }

  async function uploadFile(fields: FormData) {
    const file = fields.get("evidenceFile");
    if (!(file instanceof File) || !file.size) throw new Error("Choose a file with content.");
    requestId.current ??= crypto.randomUUID();
    const saved = await request.uploadEvidence<ProjectEvidenceVersion>(path,
      { file, requestId: requestId.current, replacement: replacing?.id });
    selectReplacement(null);
    refreshFiles();
    setMessage(saved.state === "ready" ? "Evidence uploaded and ready." : "Evidence uploaded and awaiting validation.");
  }

  async function searchEvidence(fields: FormData) {
    const phrase = String(fields.get("query") ?? "").trim();
    const result = await request<{ matches: EvidenceMatch[] }>(`${path}/search`, {
      method: "POST", body: { query: phrase },
    });
    setQuery(phrase);
    setMatches(result.matches);
  }

  return <Panel title="Evidence files">
    <RequestStatus result={evidence} label="evidence files" />
    {options && <>
      {editable && !options.uploadsEnabled && <p className="muted">File upload is unavailable in this environment.</p>}
      {editable && options.uploadsEnabled && <form ref={uploadForm} key={replacing?.id ?? "new"} className="form-stack compact"
        onSubmit={(event) => upload.submit(event, uploadFile)}>
        <label>{replacing ? `Replacement for ${replacing.title}` : "Upload an evidence file"}
          <input type="file" name="evidenceFile" accept={acceptedEvidenceExtensions}
            required disabled={upload.busy} onChange={() => { requestId.current = null; }} />
        </label>
        <p className="muted">Text and CSV up to 512 KiB. PDF, DOCX and XLSX up to 8 MiB await validation.</p>
        <div className="evidence-actions">
          <button className="button primary" disabled={upload.busy}>
            {upload.busy ? "Uploading…" : replacing ? "Upload replacement" : "Upload file"}
          </button>
          {replacing && <button type="button" className="button secondary" disabled={upload.busy}
            onClick={() => selectReplacement(null)}>Cancel replacement</button>}
        </div>
      </form>}
      {upload.error && <p className="notice error" role="alert">{upload.error}</p>}
      <div role="status">{message && <p className="notice">{message}</p>}</div>
      {options.files.length === 0 ? <p className="muted">This project has no uploaded files yet.</p> : <>
        {options.files.some((file) => file.latest && (file.state === "unscanned" || file.state === "extracting")) &&
          <button type="button" className="text-button" onClick={evidence.reload}>Refresh processing status</button>}
        <form className="form-stack compact evidence-search" onSubmit={(event) => search.submit(event, searchEvidence)}>
          <label>Search ready evidence <input name="query" type="search" required maxLength={2000} /></label>
          <button className="button secondary" disabled={search.busy}>{search.busy ? "Searching…" : "Search evidence"}</button>
        </form>
        {search.error && <p className="notice error" role="alert">{search.error}</p>}
        {matches && <section className="evidence-search-results">
          <h3>Matches for {query}</h3>
          {matches.length === 0 && <p className="muted">No matching evidence.</p>}
          <ul className="notes-list">{matches.map((match) => {
            const open = reading?.fileId === match.evidenceVersionId && reading.anchor === match.sourceAnchor;
            return <li key={match.id}>
              <p>{match.content}</p>
              <button className="text-button" aria-expanded={open}
                onClick={() => setReading(open ? null : { fileId: match.evidenceVersionId, anchor: match.sourceAnchor })}>
                {open ? "Close source" : `Open source at ${match.sourceAnchor}`}
              </button>
              {open && <EvidenceExtracts request={request} path={`${path}/${encodeURIComponent(match.evidenceVersionId)}/extracts`}
                anchor={match.sourceAnchor} />}
            </li>;
          })}</ul>
        </section>}
        <ul className="notes-list evidence-files">
          {options.files.map((file) => <li key={file.id}>
            <EvidenceFileRow request={request} path={path} file={file} reading={reading?.fileId === file.id && !reading.anchor}
              canReplace={editable && options.uploadsEnabled && !upload.busy} canDownload={options.uploadsEnabled}
              onReplace={() => selectReplacement(file)} onRead={() => setReading(
                reading?.fileId === file.id && !reading.anchor ? null : { fileId: file.id },
              )}
              onWithdrawn={() => { refreshFiles(); setMessage("Evidence withdrawn."); }} />
          </li>)}
        </ul>
      </>}
    </>}
  </Panel>;
}

function EvidenceFileRow({ request, path, file, reading, canReplace, canDownload, onReplace, onRead, onWithdrawn }: {
  request: WorkspaceApi;
  path: string;
  file: ProjectEvidenceVersion;
  reading: boolean;
  canReplace: boolean;
  canDownload: boolean;
  onReplace: () => void;
  onRead: () => void;
  onWithdrawn: () => void;
}) {
  const withdrawal = useMutation();
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const filePath = `${path}/${encodeURIComponent(file.id)}`;
  const available = file.latest && file.state === "ready";
  const processingMessage = file.processingOutcome && processingMessages[file.processingOutcome];

  async function download() {
    if (downloading) return;
    setDownloading(true);
    setDownloadError("");
    try {
      const blob = await request.download(`${filePath}/file`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.title;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setDownloadError(errorMessage(error));
    } finally {
      setDownloading(false);
    }
  }

  return <>
    <h3>{file.title}</h3>
    <p className="muted">Version {file.version} · {file.latest ? evidenceStates[file.state] : "Superseded"}</p>
    {file.latest && file.state !== "withdrawn" && <>
      {processingMessage && <p className="muted">{processingMessage}</p>}
      <div className="evidence-actions">
        {available && <button className="button secondary" aria-expanded={reading} onClick={onRead}>
          {reading ? "Close extract" : "Read extract"}
        </button>}
        {available && canDownload && <button className="button secondary" disabled={downloading} onClick={download}>
          {downloading ? "Downloading…" : "Download original"}
        </button>}
        {canReplace && <button className="button secondary" onClick={onReplace}>Replace file</button>}
        <button className="text-button" aria-expanded={confirming} onClick={() => setConfirming(!confirming)}>Withdraw</button>
      </div>
      {confirming && <form className="evidence-actions"
        onSubmit={(event) => withdrawal.submit(event, async () => {
          await request(`${filePath}/withdraw`, { method: "POST", body: {} });
          onWithdrawn();
        })}>
        <p>Withdraw this version from future assessment and source viewing?</p>
        <button className="button secondary" disabled={withdrawal.busy}>Confirm withdrawal</button>
      </form>}
      {withdrawal.error && <p className="notice error" role="alert">{withdrawal.error}</p>}
      {downloadError && <p className="notice error" role="alert">{downloadError}</p>}
      {available && reading && <EvidenceExtracts request={request} path={`${filePath}/extracts`} />}
    </>}
  </>;
}

export function ProjectEvidenceExcerpt({ request, path, versionId, chunkId }: {
  request: WorkspaceApi;
  path: string;
  versionId: string;
  chunkId: string;
}) {
  const result = useRemote<{ excerpt: { anchor: string; content: string } }>(request,
    `${path}/${encodeURIComponent(versionId)}/extracts/${encodeURIComponent(chunkId)}`);
  return <Panel title="Evidence excerpt">
    <Link className="back-link" href={`/${path}`}>Back to project evidence</Link>
    <RequestStatus result={result} label="evidence excerpt" />
    {result.data && <div className="evidence-extracts">
      <h3>{result.data.excerpt.anchor}</h3>
      <p className="assessment-narrative">{result.data.excerpt.content}</p>
    </div>}
  </Panel>;
}

function EvidenceExtracts({ request, path, anchor }: { request: WorkspaceApi; path: string; anchor?: string }) {
  const result = useRemote<{ extracts: { id: string; anchor: string; content: string }[] }>(request, path);
  const [limit, setLimit] = useState(50);
  const start = Math.max(0, (result.data?.extracts.findIndex((extract) => extract.anchor === anchor) ?? 0) - 2);
  return <section className="evidence-extracts">
    <RequestStatus result={result} label="evidence extract" />
    {result.data && <>
      <ol className="notes-list">
        {result.data.extracts.slice(start, start + limit).map((extract) => <li key={extract.id}
          className={extract.anchor === anchor ? "evidence-current-location" : undefined}>
          <strong>{extract.anchor}</strong><p>{extract.content}</p>
        </li>)}
      </ol>
      {result.data.extracts.length > start + limit && <button className="button secondary" onClick={() => setLimit(limit + 50)}>
        Show more excerpts
      </button>}
    </>}
  </section>;
}
