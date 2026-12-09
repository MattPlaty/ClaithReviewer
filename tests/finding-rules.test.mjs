import assert from "node:assert/strict";
import test from "node:test";

import { resolveFinding } from "../src/domain/finding-rules.ts";
import { evaluateLegacyExclusion } from "../src/domain/legacy-exclusion.ts";
import { resolveFinding as resolveOriginalFinding } from "../reference/claif-mvp/src/domain/finding-rules.ts";

const baselineFinding = {
  applicability: "applicable",
  exclusionReviewed: false,
  localOutcome: "demonstrated",
  proposedIntegratedOutcome: "demonstrated",
  requiredOutcomeUnmet: false,
  materialUnknown: false,
  unresolvedContradiction: false,
  conditions: [],
};

const essentialCondition = {
  kind: "minimum",
  applicability: "applicable",
  materiality: "material",
  outcome: "breached",
};

const findingOutcomes = [
  "demonstrated",
  "partly demonstrated",
  "not demonstrated",
  "unknown",
];

for (const proposedOutcome of findingOutcomes) {
  test(`a known essential breach overrides the proposal '${proposedOutcome}'`, () => {
    const finding = resolveFinding({
      ...baselineFinding,
      proposedIntegratedOutcome: proposedOutcome,
      conditions: [essentialCondition],
    });

    assert.equal(finding.integratedOutcome, "not demonstrated");
    assert.equal(finding.reason, "essential_breach");
  });
}

test("material uncertainty prevents an unsupported positive conclusion", () => {
  const finding = resolveFinding({
    ...baselineFinding,
    conditions: [{ ...essentialCondition, outcome: "unknown" }],
  });

  assert.equal(finding.integratedOutcome, "unknown");
});

test("a reviewed exclusion has no finding outcome", () => {
  const finding = evaluateLegacyExclusion({
    reviewed: true,
    contradiction: false,
  });

  assert.equal(finding.applicability, "not applicable");
  assert.equal(finding.integratedOutcome, null);
  assert.equal(finding.localOutcome, null);
});

test("adverse evidence reopens a reviewed exclusion", () => {
  const finding = evaluateLegacyExclusion({
    reviewed: true,
    contradiction: false,
    essential: "breached",
  });

  assert.equal(finding.applicability, "pending");
  assert.equal(finding.integratedOutcome, "not demonstrated");
});

test("the readable rule implementation preserves the original decisions", () => {
  const conditionScenarios = [
    [],
    [essentialCondition],
    [{ ...essentialCondition, outcome: "unknown" }],
    [{ ...essentialCondition, applicability: "not applicable" }],
    [{ ...essentialCondition, outcome: "satisfied", materiality: "pending" }],
    [{ ...essentialCondition, outcome: "unknown", materiality: "not material" }],
    [essentialCondition, { ...essentialCondition, outcome: "unknown" }],
  ];

  // Exercise independent input combinations against the preserved source,
  // including exclusions, uncertainty and all four proposed outcomes.
  for (const applicability of ["applicable", "not applicable", "pending"]) {
    for (const proposedIntegratedOutcome of findingOutcomes) {
      for (const conditionScenario of conditionScenarios) {
        for (let flagCombination = 0; flagCombination < 16; flagCombination += 1) {
          const findingInput = {
            ...baselineFinding,
            applicability,
            proposedIntegratedOutcome,
            conditions: conditionScenario,
            exclusionReviewed: Boolean(flagCombination & 1),
            requiredOutcomeUnmet: Boolean(flagCombination & 2),
            materialUnknown: Boolean(flagCombination & 4),
            unresolvedContradiction: Boolean(flagCombination & 8),
          };

          assert.deepEqual(
            resolveFinding(findingInput),
            resolveOriginalFinding(findingInput),
          );
        }
      }
    }
  }
});
