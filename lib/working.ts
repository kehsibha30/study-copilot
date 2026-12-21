// Structured step-by-step working from a solver. Pure parsing and tidy-up: no AI, no database.

import { z } from "zod";
import { norm } from "./keycore.ts";

export const QUESTION_TYPES = ["numeric", "combined", "assertion_reason", "match", "multi_statement", "figure", "recall", "other"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export type OptionCheck = { label: string; ok: boolean };
export type StatementCheck = { id: string; ok: boolean; text?: string };
export type MatchPair = { left: string; right: string };

export type Working = {
  n: number;
  questionType: QuestionType;
  steps: string[];
  computedAnswer: string | null;
  matchedOption: string | null;
  optionChecks: OptionCheck[];
  statementChecks: StatementCheck[];
  matchPairs: MatchPair[];
  expression: string | null;
  unit: string | null;
  confidence: "high" | "medium" | "low";
  figureNote: string | null;
  family: "claude" | "gemini" | "escalate" | "fallback";
  short: string;
};

export const WorkingItemSchema = z.object({
  n: z.number(),
  question_type: z.string().optional().nullable(),
  steps: z.array(z.union([z.string(), z.object({ text: z.string() })])).optional().nullable(),
  computed_answer: z.string().nullable().optional(),
  matched_option: z.string().nullable().optional(),
  option_checks: z.array(z.object({ label: z.string(), ok: z.boolean() })).optional().nullable(),
  statement_checks: z
    .array(z.object({ id: z.union([z.string(), z.number()]), ok: z.boolean(), text: z.string().optional() }))
    .optional()
    .nullable(),
  match_pairs: z.array(z.object({ left: z.union([z.string(), z.number()]), right: z.union([z.string(), z.number()]) })).optional().nullable(),
  expression: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
  confidence: z.string().optional().nullable(),
  figure_note: z.string().nullable().optional(),
  answer: z.string().nullable().optional(),
});

export const WorkingBatchSchema = z.object({
  answers: z.array(WorkingItemSchema),
});

export type WorkingItem = z.infer<typeof WorkingItemSchema>;

const TYPE_ALIASES: Record<string, QuestionType> = {
  numeric: "numeric",
  calculation: "numeric",
  numerical: "numeric",
  combined: "combined",
  both: "combined",
  assertion_reason: "assertion_reason",
  assertion: "assertion_reason",
  "assertion-reason": "assertion_reason",
  match: "match",
  matching: "match",
  match_the_following: "match",
  multi_statement: "multi_statement",
  statement: "multi_statement",
  figure: "figure",
  diagram: "figure",
  recall: "recall",
  definition: "recall",
  other: "other",
};

export function asQuestionType(raw: string | null | undefined): QuestionType {
  if (!raw) return "other";
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return TYPE_ALIASES[key] ?? "other";
}

function asConfidence(raw: string | null | undefined): Working["confidence"] {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "high" || v === "medium" || v === "low") return v;
  if (v === "sure" || v === "certain") return "high";
  if (v === "unsure" || v === "guess") return "low";
  return "medium";
}

function stepText(step: string | { text: string }): string {
  return (typeof step === "string" ? step : step.text).replace(/\s+/g, " ").trim();
}

export function tidySteps(steps: Array<string | { text: string }> | null | undefined, limit = 8): string[] {
  const out: string[] = [];
  for (const step of steps ?? []) {
    const text = stepText(step);
    if (!text) continue;
    if (out[out.length - 1] === text) continue;
    out.push(text.slice(0, 280));
    if (out.length >= limit) break;
  }
  return out;
}

export function shortWorking(steps: string[], computed: string | null, matched: string | null): string {
  if (steps.length > 0) return steps.slice(0, 3).join(" ");
  if (computed) return computed;
  if (matched) return `Option ${matched}`;
  return "No working was saved for this question.";
}

export function parseWorkingItem(raw: unknown, family: Working["family"] = "claude"): Working | null {
  const parsed = WorkingItemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  const steps = tidySteps(item.steps ?? []);
  const matched = norm(item.matched_option ?? item.answer ?? "") || null;
  const computed = item.computed_answer?.trim() || null;
  const optionChecks = (item.option_checks ?? [])
    .map((c) => ({ label: norm(c.label), ok: Boolean(c.ok) }))
    .filter((c) => c.label);
  const statementChecks = (item.statement_checks ?? []).map((c) => ({
    id: String(c.id).trim(),
    ok: Boolean(c.ok),
    ...(c.text ? { text: c.text.trim() } : {}),
  }));
  const matchPairs = (item.match_pairs ?? []).map((p) => ({ left: String(p.left).trim(), right: String(p.right).trim() }));
  return {
    n: item.n,
    questionType: asQuestionType(item.question_type),
    steps,
    computedAnswer: computed,
    matchedOption: matched,
    optionChecks,
    statementChecks,
    matchPairs,
    expression: item.expression?.trim() || null,
    unit: item.unit?.trim() || null,
    confidence: asConfidence(item.confidence),
    figureNote: item.figure_note?.trim() || null,
    family,
    short: shortWorking(steps, computed, matched),
  };
}

export function parseWorkingBatch(raw: unknown, family: Working["family"] = "claude"): Working[] {
  const batch = WorkingBatchSchema.safeParse(raw);
  if (batch.success) {
    return batch.data.answers.map((item) => parseWorkingItem(item, family)).filter((w): w is Working => Boolean(w));
  }
  if (raw && typeof raw === "object" && Array.isArray((raw as { answers?: unknown }).answers)) {
    return ((raw as { answers: unknown[] }).answers).map((item) => parseWorkingItem(item, family)).filter((w): w is Working => Boolean(w));
  }
  return [];
}

export function workingHasSteps(working: Working | null | undefined): boolean {
  return Boolean(working && working.steps.length > 0);
}
