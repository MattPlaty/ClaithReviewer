/** Model output must be validated before it reaches these deterministic rules. */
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
  reason:
    | "essential_breach"
    | "material_unknown"
    | "applicability_pending"
    | "reviewed_exclusion"
    | "model_proposal";
}>;

function describesEssentialBreach(condition: ConditionInput): boolean {
  return (
    condition.applicability === "applicable" &&
    condition.kind === "minimum" &&
    condition.outcome === "breached"
  );
}

function describesMaterialUncertainty(condition: ConditionInput): boolean {
  if (condition.applicability === "not applicable") {
    return false;
  }

  if (condition.materiality === "pending") {
    return true;
  }

  return (
    condition.materiality === "material" &&
    (condition.outcome === "unknown" || condition.applicability === "pending")
  );
}

/**
 * Preserve the original Cliath v0.2 precedence: a known essential failure
 * outweighs uncertainty; an unsupported exclusion cannot hide either one.
 */
export function resolveFinding(findingInput: FindingInput): FindingResult {
  const hasEssentialBreach =
    findingInput.requiredOutcomeUnmet ||
    findingInput.conditions.some(describesEssentialBreach);

  const hasMaterialUncertainty =
    findingInput.materialUnknown ||
    findingInput.unresolvedContradiction ||
    findingInput.conditions.some(describesMaterialUncertainty);

  if (hasEssentialBreach || hasMaterialUncertainty) {
    return {
      applicability:
        findingInput.applicability === "not applicable"
          ? "pending"
          : findingInput.applicability,
      localOutcome: findingInput.localOutcome,
      integratedOutcome: hasEssentialBreach ? "not demonstrated" : "unknown",
      reason: hasEssentialBreach ? "essential_breach" : "material_unknown",
    };
  }

  // A genuine exclusion requires an independently recorded human decision.
  if (
    findingInput.applicability === "not applicable" &&
    findingInput.exclusionReviewed
  ) {
    return {
      applicability: "not applicable",
      localOutcome: null,
      integratedOutcome: null,
      reason: "reviewed_exclusion",
    };
  }

  if (findingInput.applicability !== "applicable") {
    return {
      applicability: "pending",
      localOutcome: findingInput.localOutcome,
      integratedOutcome: "unknown",
      reason: "applicability_pending",
    };
  }

  return {
    applicability: "applicable",
    localOutcome: findingInput.localOutcome,
    integratedOutcome: findingInput.proposedIntegratedOutcome,
    reason: "model_proposal",
  };
}
