"use client";


import { useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  identityErrorCode,
  loadIdentity,
} from "./browser-identity.ts";
import type {
  BrowserIdentity,
  BrowserIdentityConfiguration,
  BrowserUser,
  TotpResolver,
  TotpSecret,
} from "./browser-identity.ts";
import { CliathWordmark } from "./cliath-wordmark.tsx";
import { SignedInWorkspace } from "./workspace-views.tsx";
import { workspaceApi } from "./workspace-api.ts";
import type { AccountRole } from "./workspace-api.ts";
import { QRCodeCanvas } from "qrcode.react";

type SignInStep =
  | { kind: "password" }
  | { kind: "verify"; user: BrowserUser }
  | { kind: "enrol"; user: BrowserUser; secret?: TotpSecret }
  | { kind: "challenge"; resolver: TotpResolver; factorId: string }
  | { kind: "account"; user: BrowserUser }
  | { kind: "signed-in"; user: BrowserUser; role: AccountRole };

const identityErrors: Record<string, string> = {
  "auth/invalid-credential": "Check your email and password and try again.",
  "auth/invalid-verification-code": "Enter a new code from your authenticator app.",
  "auth/code-expired": "Enter a fresh code from your authenticator app.",
  "auth/too-many-requests": "Too many attempts. Wait a moment and try again.",
  "auth/network-request-failed": "Could not reach the sign-in service. Check your connection and try again.",
  "auth/requires-recent-login": "Sign in again before setting up your authenticator.",
};

export function WorkspaceApp({ configuration, children }: {
  configuration: BrowserIdentityConfiguration | null;
  children: ReactNode;
}) {
  const [step, setStep] = useState<SignInStep>({ kind: "password" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const identityPromise = useRef<Promise<BrowserIdentity> | null>(null);
  const actionInProgress = useRef(false);

  function identity() {
    if (!configuration) {
      throw new Error("Development sign-in is not configured.");
    }
    identityPromise.current ??= loadIdentity(configuration).catch(() => {
      identityPromise.current = null;
      throw new Error("Could not load the sign-in service. Try again.");
    });
    return identityPromise.current;
  }

  async function run(action: () => Promise<void>) {
    if (actionInProgress.current) return;
    actionInProgress.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (failure) {
      const code = identityErrorCode(failure);
      setError(code?.startsWith("auth/")
        ? identityErrors[code] ?? "Sign-in could not be completed. Try again or ask your administrator."
        : failure instanceof Error ? failure.message : "Sign-in could not be completed.");
    } finally {
      actionInProgress.current = false;
      setBusy(false);
    }
  }

  async function openAccount(user: BrowserUser) {
    const account = await workspaceApi(user)<{ role: AccountRole }>("account");
    setStep({ kind: "signed-in", user, role: account.role });
  }

  async function advance(user: BrowserUser) {
    if (!user.emailVerified) {
      setStep({ kind: "verify", user });
      return;
    }
    const { authenticationSdk, authentication } = await identity();
    if ((await user.getIdTokenResult()).signInSecondFactor === "totp") {
      setStep({ kind: "account", user });
      await openAccount(user);
      return;
    }
    const enrolled = authenticationSdk.multiFactor(user).enrolledFactors.some(
      (factor) => factor.factorId === authenticationSdk.TotpMultiFactorGenerator.FACTOR_ID,
    );
    if (enrolled) {
      await authenticationSdk.signOut(authentication);
      setStep({ kind: "password" });
      setNotice("Sign in again and enter the code from your authenticator app.");
      return;
    }
    setStep({ kind: "enrol", user });
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const credentials = new FormData(form);
    const email = String(credentials.get("email") ?? "").trim();
    const password = String(credentials.get("password") ?? "");
    const passwordField = form.elements.namedItem("password");
    if (passwordField instanceof HTMLInputElement) passwordField.value = "";

    await run(async () => {
      const { authenticationSdk, authentication } = await identity();
      let user: BrowserUser;
      try {
        ({ user } = await authenticationSdk.signInWithEmailAndPassword(authentication, email, password));
      } catch (failure) {
        if (identityErrorCode(failure) !== "auth/multi-factor-auth-required") throw failure;
        const resolver = authenticationSdk.getMultiFactorResolver(authentication, failure);
        const authenticator = resolver.hints.find(
          (factor) => factor.factorId === authenticationSdk.TotpMultiFactorGenerator.FACTOR_ID,
        );
        if (!authenticator) throw new Error("Ask your administrator to set up an authenticator app for this account.");
        setStep({ kind: "challenge", resolver, factorId: authenticator.uid });
        return;
      }
      await advance(user);
    });
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") ?? "").trim();
    form.reset();
    await run(async () => {
      const { authenticationSdk } = await identity();
      const generator = authenticationSdk.TotpMultiFactorGenerator;
      if (step.kind === "challenge") {
        const { user } = await step.resolver.resolveSignIn(generator.assertionForSignIn(step.factorId, code));
        await advance(user);
        return;
      }
      if (step.kind === "enrol" && step.secret) {
        await authenticationSdk.multiFactor(step.user).enroll(
          generator.assertionForEnrollment(step.secret, code), "Cliath authenticator",
        );
        await step.user.reload();
        await advance(step.user);
      }
    });
  }

  async function signOut() {
    await run(async () => {
      const { authentication, authenticationSdk } = await identity();
      await authenticationSdk.signOut(authentication);
      setStep({ kind: "password" });
    });
  }

  if (step.kind === "signed-in") {
    return <SignedInWorkspace key={step.user.uid} user={step.user} role={step.role}
      onSignOut={signOut} signOutPending={busy} signOutError={error}>{children}</SignedInWorkspace>;
  }

  return (
    <main className="sign-in-layout">
      <div className="welcome-panel">
        <div className="wordmark"><CliathWordmark /></div>
        <div className="welcome-copy">
          <p className="eyebrow">Facilities management assurance</p>
          <h1>Your consultant workspace</h1>
          <p>Manage client projects, keep assessment notes and review evidence in the project it belongs to.</p>
        </div>
      </div>
      <div className="entry-panel">
        <div className="entry-content">
          {step.kind === "password" && (
            <>
              <h2>Sign in to Cliath</h2>
              <p className="muted">Use the email address on your Cliath invitation.</p>
              {!configuration && <p className="notice" role="status">Development sign-in is waiting for hosted configuration.</p>}
              <form className="form-stack" onSubmit={signIn}>
                <label>Email address <input name="email" autoComplete="username" type="email" required disabled={!configuration || busy} /></label>
                <label>Password <input name="password" autoComplete="current-password" type="password" required disabled={!configuration || busy} /></label>
                <button className="button primary" disabled={!configuration || busy}>{busy ? "Signing in…" : "Continue"}</button>
              </form>
            </>
          )}
          {step.kind === "verify" && (
            <>
              <h2>Verify your email</h2>
              <p className="muted">Open the link sent to {step.user.email}, then check again here.</p>
              <div className="form-stack">
                <button className="button primary" disabled={busy} onClick={() => run(async () => {
                  const { authenticationSdk } = await identity();
                  await authenticationSdk.sendEmailVerification(step.user);
                  setNotice("Verification email sent.");
                })}>Send verification email</button>
                <button className="button secondary" disabled={busy} onClick={() => run(async () => {
                  await step.user.reload();
                  await advance(step.user);
                  if (!step.user.emailVerified) setNotice("The address still needs verification.");
                })}>Check verification</button>
              </div>
            </>
          )}
          {step.kind === "enrol" && (
            <>
              <h2>Set up an authenticator</h2>
              <p className="muted">Add a time-based account in your authenticator app. Enter its six-digit code to finish setup.</p>
              {step.secret
                ? (
                    <div>
                      <QRCodeCanvas
                        value={step.secret.generateQrCodeUrl(step.user.email ?? undefined, "Cliath")}
                        size={216}
                        marginSize={4}
                        role="img"
                        aria-label="Cliath authenticator setup QR code"
                      />
                      <details>
                        <summary>Use a setup key instead</summary>
                        <p className="notice setup-key">
                          <strong>Setup key</strong>
                          <code>{step.secret.secretKey}</code>
                        </p>
                      </details>
                    </div>
                  )
                : <button className="button primary" disabled={busy} onClick={() => run(async () => {
                  const { authenticationSdk } = await identity();
                  const session = await authenticationSdk.multiFactor(step.user).getSession();
                  const secret = await authenticationSdk.TotpMultiFactorGenerator.generateSecret(session);
                  setStep({ ...step, secret });
                })}>Show QR code</button>}
            </>
          )}
          {step.kind === "challenge" && (
            <><h2>Enter your authenticator code</h2><p className="muted">Use the current six-digit code for your Cliath account.</p></>
          )}
          {step.kind === "account" && (
            <>
              <h2>Open your workspace</h2>
              <p className="muted">Your authenticator sign-in is complete.</p>
              <button className="button primary" disabled={busy} onClick={() => run(() => openAccount(step.user))}>
                {busy ? "Checking access…" : "Check access"}
              </button>
            </>
          )}
          {(step.kind === "challenge" || (step.kind === "enrol" && step.secret)) && (
            <form className="form-stack" onSubmit={submitCode}>
              <label>Authenticator code <input key={step.kind} name="code" autoFocus autoComplete="one-time-code"
                inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required disabled={busy} /></label>
              <button className="button primary" disabled={busy}>{busy ? "Checking…" : "Verify code"}</button>
            </form>
          )}
          {step.kind !== "password" && <button className="text-button" onClick={signOut} disabled={busy}>Start again</button>}
          {notice && <p className="notice" role="status">{notice}</p>}
          {error && <p className="notice error" role="alert">{error}</p>}
        </div>
      </div>
    </main>
  );
}
