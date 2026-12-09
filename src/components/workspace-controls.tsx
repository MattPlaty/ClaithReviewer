"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import type { WorkspaceApi } from "./workspace-api.ts";

interface RemoteResult<Data> {
  data?: Data;
  loading: boolean;
  error?: string;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The request could not be completed.";
}

/** Private content is rendered after the browser first tries the URL fragment. */
export function useNavigatedAnchor(contentReady: boolean) {
  useEffect(() => {
    if (!contentReady) return;
    function openAnchor() {
      const target = document.getElementById(window.location.hash.slice(1));
      if (!target) return;
      if (target instanceof HTMLDetailsElement) {
        target.open = true;
        target.querySelector("summary")?.focus({ preventScroll: true });
      } else {
        target.focus({ preventScroll: true });
      }
      target.scrollIntoView({ block: "start" });
    }
    openAnchor();
    window.addEventListener("hashchange", openAnchor);
    return () => window.removeEventListener("hashchange", openAnchor);
  }, [contentReady]);
}

export function useRemote<Data>(request: WorkspaceApi, path: string) {
  const [result, setResult] = useState<RemoteResult<Data>>({ loading: true });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    request<Data>(path, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setResult({ data, loading: false });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult({ error: errorMessage(error), loading: false });
    });
    return () => controller.abort();
  }, [request, path, revision]);
  const reload = useCallback(() => {
    setResult((previous) => ({ ...previous, loading: true, error: undefined }));
    setRevision((previous) => previous + 1);
  }, []);
  return {
    ...result,
    reload,
    updateData(update: (data: Data) => Data) {
      setResult((previous) => previous.data === undefined
        ? previous
        : { ...previous, data: update(previous.data) });
    },
  };
}

export function useMutation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>, action: (fields: FormData) => Promise<void>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      await action(new FormData(form));
      form.reset();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, submit };
}

export function RequestStatus({ result, label }: { result: RemoteResult<unknown> & { reload: () => void }; label: string }) {
  if (result.error) return <div className="request-error">
    <p className="notice error" role="alert">{result.error}</p>
    <button className="button secondary" onClick={result.reload}>Retry {label}</button>
  </div>;
  return result.loading ? <p className="muted" role="status">Loading {label}…</p> : null;
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel"><h2>{title}</h2>{children}</section>;
}

