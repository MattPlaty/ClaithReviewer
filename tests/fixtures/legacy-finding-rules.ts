// Server/worker domain code. Treat model output as untrusted input and validate
// its JSON shape at the model adapter before calling this typed function.
export type FindingOutcome =
  | "demonstrated"
  | "partly demonstrated"
  | "not demonstrated"
  | "unknown";
export type Applicability = "applicable" | "not applicable" | "pending";
export type ConditionInput = Readonly<{
  kind: "minimum" | "coordination" | "tradeoff";
  applicability: Applicability;
  materiality: "material" | "not material" | "pending";
  outcome: "satisfied" | "partly supported" | "breached" | "unknown";
}>;
export type FindingInput = Readonly<{
  applicability: Applicability;
  // Only a server-validated, named reviewer decision can set this flag.
  exclusionReviewed: boolean;
  localOutcome: FindingOutcome;
  proposedIntegratedOutcome: FindingOutcome;
  requiredOutcomeUnmet: boolean;
  materialUnknown: boolean;
  unresolvedContradiction: boolean;
  conditions: readonly ConditionInput[];
}>;
export type FindingResult = Readonly<{
  applicability: Applicability;
  localOutcome: FindingOutcome | null;
  integratedOutcome: FindingOutcome | null;
  reason: "essential_breach" | "material_unknown" | "applicability_pending"
    | "reviewed_exclusion" | "model_proposal";
}>;

export function resolveFinding(input: FindingInput): FindingResult {
  // Known essential failures outrank uncertainty, including an unsupported
  // exclusion. This precedence is also in the existing v0.2 build contract.
  const essentialBreach = input.requiredOutcomeUnmet || input.conditions.some(
    c => c.applicability === "applicable" && c.kind === "minimum" && c.outcome === "breached",
  );
  const materialUnknown = input.materialUnknown || input.unresolvedContradiction
    || input.conditions.some(c => c.applicability !== "not applicable" && (
      c.materiality === "pending"
      || (c.materiality === "material" && (c.outcome === "unknown" || c.applicability === "pending"))
    ));
  if (essentialBreach) {
    return {
      applicability: input.applicability === "not applicable" ? "pending" : input.applicability,
      localOutcome: input.localOutcome,
      integratedOutcome: "not demonstrated",
      reason: "essential_breach",
    };
  }
  if (materialUnknown) {
    return {
      applicability: input.applicability === "not applicable" ? "pending" : input.applicability,
      localOutcome: input.localOutcome,
      integratedOutcome: "unknown",
      reason: "material_unknown",
    };
  }
  if (input.applicability === "not applicable" && input.exclusionReviewed) {
    return { applicability: "not applicable", localOutcome: null, integratedOutcome: null, reason: "reviewed_exclusion" };
  }
  if (input.applicability !== "applicable") {
    return { applicability: "pending", localOutcome: input.localOutcome, integratedOutcome: "unknown", reason: "applicability_pending" };
  }
  return {
    applicability: "applicable",
    localOutcome: input.localOutcome,
    integratedOutcome: input.proposedIntegratedOutcome,
    reason: "model_proposal",
  };
}
