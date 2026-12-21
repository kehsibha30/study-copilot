// Tier 1: take a model's working and, where the question allows, prove the option in code.

import { evaluateAndMatch } from "./eval.ts";
import { optionExists, resolveFromWorking } from "./options.ts";
import { norm, type KQuestion } from "./keycore.ts";
import type { Working } from "./working.ts";

export type Proof = {
  label: string | null;
  byCalculation: boolean;
  byLogic: boolean;
  working: Working;
};

export function proveWorking(q: KQuestion, working: Working): Proof {
  const next: Working = { ...working, steps: [...working.steps] };
  let byCalculation = false;
  let byLogic = false;
  let label: string | null = null;

  const numeric = evaluateAndMatch(working.expression, working.unit, working.computedAnswer, q.options);
  if (numeric && numeric.labels.length === 1) {
    label = numeric.labels[0];
    byCalculation = true;
    next.matchedOption = label;
    if (!next.computedAnswer) next.computedAnswer = `${numeric.value}${numeric.unit ? ` ${numeric.unit}` : ""}`;
  }

  const logic = resolveFromWorking(q, working);
  if (logic && optionExists(q, logic)) {
    if (!label) label = logic;
    else if (label !== logic && byCalculation) {
      // Calculation wins for a numeric; logic still recorded on the working.
    } else label = logic;
    byLogic = true;
    if (!byCalculation) next.matchedOption = logic;
  }

  if (!label) {
    const guessed = norm(working.matchedOption);
    if (optionExists(q, guessed)) label = guessed;
  }

  if (label) next.matchedOption = label;
  return { label, byCalculation, byLogic, working: next };
}
