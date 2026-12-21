// Checks the no-key solver's code: maths and units, combined options, consensus, working parser, key hiding.
// Run: npm run check:solver
import { evaluateAndMatch, evaluateExpression, matchNumericOptions, parseQuantity, quantitiesMatch } from "../lib/eval.ts";
import { pagesSafeToDrop, questionsLostByHidingPages } from "../lib/hidekey.ts";
import { resolveAssertionReason, resolveCombined, resolveMatch, resolveMultiStatement } from "../lib/options.ts";
import { decideAiAnswer, needsEscalation, shouldRecheck, trustBadge } from "../lib/consensus.ts";
import { parseWorkingBatch, parseWorkingItem } from "../lib/working.ts";
import { proveWorking } from "../lib/verify.ts";
import type { KQuestion } from "../lib/keycore.ts";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) {
    failures++;
    console.error("FAIL", name, detail);
  } else console.log("ok  ", name);
};

const opts = (...t: string[]) => t.map((text, i) => ({ label: String(i + 1), text }));
const q = (n: number, text: string, options: { label: string; text: string }[], hasFigure = false): KQuestion => ({
  n,
  type: "mcq",
  text,
  options,
  hasFigure,
});

// ---- maths and units ----
check("eval: 12/3", evaluateExpression("12/3") === 4);
check("eval: 2*3.14*7", Math.abs((evaluateExpression("2*3.14*7") ?? 0) - 43.96) < 0.01);
check("eval: sqrt(16)", evaluateExpression("sqrt(16)") === 4);
check("eval: 3 x 10^8", evaluateExpression("3 x 10^8") === 300000000);
check("eval: rejects words", evaluateExpression("about twelve") === null);
check("units: 30 cm parses", parseQuantity("30 cm")?.value === 30 && parseQuantity("30 cm")?.unit === "cm");
check("units: 0.3 m matches 30 cm", quantitiesMatch(parseQuantity("0.3 m")!, parseQuantity("30 cm")!));
check("units: 1 km/h is not 1 m/s", !quantitiesMatch(parseQuantity("1 km/h")!, parseQuantity("1 m/s")!));
const speedOpts = opts("10 m/s", "36 km/h", "5 m/s", "72 km/h");
check("units: 10 m/s matches option 1 and 36 km/h", matchNumericOptions(10, "m/s", speedOpts).includes("1") && matchNumericOptions(10, "m/s", speedOpts).includes("2"));
const matched = evaluateAndMatch("15/3", "m/s", "5 m/s", opts("3 m/s", "5 m/s", "15 m/s", "45 m/s"));
check("eval: expression matches one option", matched?.labels.length === 1 && matched.labels[0] === "2", JSON.stringify(matched));

// ---- Both / All / None ----
const bothQ = q(20, "A change in which the original substance can be obtained back is called", opts("Reversible change", "Physical change", "Chemical change", "Both (1) & (2)"));
check(
  "both: 1 and 2 true picks Both, even if the model said 1",
  resolveCombined(bothQ, [
    { label: "1", ok: true },
    { label: "2", ok: true },
    { label: "3", ok: false },
    { label: "4", ok: true },
  ]) === "4"
);
const allQ = q(10, "Which of these is a metal?", opts("Iron", "Copper", "Zinc", "All of the above"));
check(
  "all: every ordinary option true picks All of the above",
  resolveCombined(allQ, [
    { label: "1", ok: true },
    { label: "2", ok: true },
    { label: "3", ok: true },
    { label: "4", ok: true },
  ]) === "4"
);
const noneQ = q(11, "Which of these is a noble gas?", opts("Oxygen", "Nitrogen", "Hydrogen", "None of the above"));
check(
  "none: every ordinary option false picks None of the above",
  resolveCombined(noneQ, [
    { label: "1", ok: false },
    { label: "2", ok: false },
    { label: "3", ok: false },
    { label: "4", ok: true },
  ]) === "4"
);

// ---- Assertion-reason, match, multi-statement ----
const arQ = q(
  30,
  "Assertion: Ice floats on water. Reason: Ice has lower density than water.",
  opts(
    "Both A and R are true and R is the correct explanation of A",
    "Both A and R are true but R is not the correct explanation of A",
    "A is true but R is false",
    "A is false but R is true"
  )
);
check(
  "AR: both true and explains picks option 1",
  resolveAssertionReason(arQ, [
    { id: "A", ok: true },
    { id: "R", ok: true },
    { id: "explain", ok: true },
  ], true) === "1"
);
check(
  "AR: A true R false picks option 3",
  resolveAssertionReason(arQ, [
    { id: "A", ok: true },
    { id: "R", ok: false },
  ], false) === "3"
);
const matchQ = q(40, "Match the following", opts("A-1, B-2, C-3", "A-2, B-1, C-3", "A-3, B-2, C-1", "A-1, B-3, C-2"));
check(
  "match: pairs pick the matching combination",
  resolveMatch(matchQ, [
    { left: "A", right: "2" },
    { left: "B", right: "1" },
    { left: "C", right: "3" },
  ]) === "2"
);
const multiQ = q(50, "Which of the following statements are correct?", opts("1 only", "1 and 2 only", "2 and 3 only", "All of the above"));
check(
  "multi: statements 1 and 2 true picks '1 and 2 only'",
  resolveMultiStatement(multiQ, [
    { id: "1", ok: true },
    { id: "2", ok: true },
    { id: "3", ok: false },
  ]) === "2"
);

// ---- working parser and proof ----
const parsed = parseWorkingItem({
  n: 20,
  question_type: "combined",
  steps: ["Reversible means you can get the original substance back.", "A physical change is often reversible.", "So both 1 and 2 fit."],
  computed_answer: "reversible and physical",
  matched_option: "1",
  option_checks: [
    { label: "1", ok: true },
    { label: "2", ok: true },
    { label: "3", ok: false },
    { label: "4", ok: true },
  ],
  confidence: "high",
});
check("parse: steps kept", Boolean(parsed && parsed.steps.length === 3 && parsed.matchedOption === "1"));
const proof = parsed ? proveWorking(bothQ, parsed) : null;
check("proof: Q20 comes out 4 from option checks", proof?.label === "4" && proof.byLogic, JSON.stringify(proof));
const batch = parseWorkingBatch({ answers: [{ n: 1, steps: [{ text: "Add 2 and 2." }], matched_option: "(2)", confidence: "medium" }] });
check("parse: batch accepts step objects and bracketed labels", batch[0]?.matchedOption === "2" && batch[0]?.steps[0] === "Add 2 and 2.");
check("parse: empty junk is dropped", parseWorkingItem({ hello: true }) === null);

const numQ = q(6, "A car travels 15 m in 3 s. Its speed is", opts("3 m/s", "5 m/s", "15 m/s", "45 m/s"));
const numWork = parseWorkingItem({
  n: 6,
  question_type: "numeric",
  steps: ["Speed = distance / time.", "15 / 3 = 5 m/s."],
  expression: "15/3",
  unit: "m/s",
  computed_answer: "5 m/s",
  matched_option: "3",
  confidence: "high",
});
const numProof = numWork ? proveWorking(numQ, numWork) : null;
check("proof: calculation overrides a wrong option letter", numProof?.label === "2" && numProof.byCalculation, JSON.stringify(numProof));

// ---- consensus, escalation, abstention ----
const wa = parseWorkingItem({ n: 1, steps: ["Step A"], matched_option: "2", confidence: "high" }, "claude")!;
const wb = parseWorkingItem({ n: 1, steps: ["Step B"], matched_option: "2", confidence: "high" }, "gemini")!;
const wc = parseWorkingItem({ n: 1, steps: ["Step C"], matched_option: "3", confidence: "low" }, "gemini")!;
const agree = decideAiAnswer({
  a: { family: "claude", proof: { label: "2", byCalculation: false, byLogic: false, working: wa } },
  b: { family: "gemini", proof: { label: "2", byCalculation: false, byLogic: false, working: wb } },
  twoFamilies: true,
});
check("consensus: two families agreeing is checked two ways", agree.answer === "2" && agree.provenance === "two_ways");
check("consensus: calculation proof wins", decideAiAnswer({
  a: { family: "claude", proof: { label: "2", byCalculation: true, byLogic: false, working: wa } },
  b: { family: "gemini", proof: { label: "3", byCalculation: false, byLogic: false, working: wc } },
  twoFamilies: true,
}).provenance === "calculation");
check(
  "escalate: disagreement needs a stronger look",
  needsEscalation({
    a: { family: "claude", proof: { label: "2", byCalculation: false, byLogic: false, working: wa } },
    b: { family: "gemini", proof: { label: "3", byCalculation: false, byLogic: false, working: wc } },
    hasFigure: false,
  })
);
const unresolved = decideAiAnswer({
  a: { family: "claude", proof: { label: "2", byCalculation: false, byLogic: false, working: wa } },
  b: { family: "gemini", proof: { label: "3", byCalculation: false, byLogic: false, working: wc } },
  twoFamilies: true,
});
check("abstain: unresolved is needs a quick check, with both workings", unresolved.provenance === "needs_check" && (unresolved.competing?.length ?? 0) >= 2 && unresolved.answer === null);
check("recheck: AI-only two-ways is already done", !shouldRecheck({ answer: "2", source: "solved", provenance: "two_ways" }));
check("recheck: unsure AI answer is checked", shouldRecheck({ answer: null, source: "unsure", provenance: "needs_check" }));
check("recheck: printed key is never rechecked", !shouldRecheck({ answer: "1", source: "printed", provenance: "book" }));
check("recheck: student matching a cheap key is still checked when provenance is missing", shouldRecheck({ answer: "2", source: "solved" }));
check("badge: four labels", trustBadge("book") === "From your book's key" && trustBadge("calculation") === "Checked by calculation" && trustBadge("two_ways") === "Checked two ways" && trustBadge("needs_check") === "Needs a quick check");

// ---- key hiding ----
const allen = [
  ...Array.from({ length: 74 }, (_, i) => ({ n: i + 1, page: Math.min(15, Math.ceil((i + 1) / 5)) })),
  { n: 75, page: 16 },
  { n: 76, page: 16 },
  { n: 77, page: 16 },
  { n: 78, page: 16 },
  { n: 79, page: 16 },
  { n: 80, page: 16 },
];
check("hide: dropping page 16 would lose Q75-80", questionsLostByHidingPages(allen, [16]).join(",") === "75,76,77,78,79,80");
const safe = pagesSafeToDrop(allen, [16]);
check("hide: page 16 is kept because questions sit on the key page", safe.keepBecauseQuestions.includes(16) && safe.drop.length === 0);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll solver checks passed");
