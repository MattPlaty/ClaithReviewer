export interface BrowserIdentityConfiguration {
  apiKey: string;
  projectId: string;
  tenantId: string;
}

export interface BrowserUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  reload(): Promise<void>;
  getIdToken(): Promise<string>;
  getIdTokenResult(): Promise<{ signInSecondFactor: string | null }>;
}

interface BrowserAuth {
  tenantId: string | null;
  currentUser: BrowserUser | null;
}

export interface TotpResolver {
  hints: ReadonlyArray<{ uid: string; factorId: string; displayName?: string | null }>;
  resolveSignIn(assertion: unknown): Promise<{ user: BrowserUser }>;
}

export interface TotpSecret {
  secretKey: string;
  generateQrCodeUrl(accountName?: string, issuer?: string): string;
}

interface BrowserAuthModule {
  initializeAuth(app: unknown, options: { persistence: unknown }): BrowserAuth;
  inMemoryPersistence: unknown;
  signInWithEmailAndPassword(auth: BrowserAuth, email: string, password: string): Promise<{ user: BrowserUser }>;
  signOut(auth: BrowserAuth): Promise<void>;
  sendEmailVerification(user: BrowserUser): Promise<void>;
  getMultiFactorResolver(auth: BrowserAuth, error: unknown): TotpResolver;
  multiFactor(user: BrowserUser): {
    getSession(): Promise<unknown>;
    enrolledFactors: ReadonlyArray<{ factorId: string }>;
    enroll(assertion: unknown, displayName: string): Promise<void>;
  };
  TotpMultiFactorGenerator: {
    FACTOR_ID: string;
    generateSecret(session: unknown): Promise<TotpSecret>;
    assertionForEnrollment(secret: TotpSecret, code: string): unknown;
    assertionForSignIn(uid: string, code: string): unknown;
  };
}

export function identityErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

export async function loadIdentity(configuration: BrowserIdentityConfiguration) {
  // Use the same versioned Google modules as the tenant's existing sign-in exercise.
  const appUrl = "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
  const authUrl = "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
  const [appSdk, authenticationSdk] = await Promise.all([
    import(/* webpackIgnore: true */ appUrl) as Promise<{ initializeApp(options: unknown): unknown }>,
    import(/* webpackIgnore: true */ authUrl) as Promise<BrowserAuthModule>,
  ]);
  const application = appSdk.initializeApp({ apiKey: configuration.apiKey, projectId: configuration.projectId });
  const authentication = authenticationSdk.initializeAuth(application, {
    persistence: authenticationSdk.inMemoryPersistence,
  });
  authentication.tenantId = configuration.tenantId;

  return { authentication, authenticationSdk };
}

export type BrowserIdentity = Awaited<ReturnType<typeof loadIdentity>>;
