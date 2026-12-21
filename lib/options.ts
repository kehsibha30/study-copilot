// Deterministic option resolvers for combined, assertion-reason, match and multi-statement MCQs.
// The model judges atomic statements; this file picks the option letter.

import { combinedParts, norm, type KOption, type KQuestion } from "./keycore.ts";
import type { MatchPair, OptionCheck, StatementCheck } from "./working.ts";

export type Resolvable = Pick<KQuestion, "options" | "text">;

function optionByLabel(q: Resolvable, label: string): KOption | undefined {
  return q.options.find((o) => o.label === norm(label));
}

export function isNoneOption(text: string): boolean {
  return /\bnone\s+of\s+(the\s+)?(above|these)\b/i.test(text);
}

export function isAllOption(text: string): boolean {
  return /\b(all|each)\s+of\s+(the\s+)?(above|these)\b/i.test(text);
}

export function looksCombined(q: Resolvable): boolean {
  return q.options.some((o) => combinedParts({ n: 0, type: "mcq", text: q.text, options: q.options, hasFigure: false }, o.label) || isNoneOption(o.text) || isAllOption(o.text));
}

export function looksAssertionReason(q: Resolvable): boolean {
  const blob = `${q.text} ${q.options.map((o) => o.text).join(" ")}`;
  return /\bassertion\b/i.test(blob) && /\breason\b/i.test(blob);
}

export function looksMatch(q: Resolvable): boolean {
  return /\bmatch\b/i.test(q.text) && q.options.some((o) => /[-–:]/.test(o.text) || /\b[a-d]\s*[-–]\s*[1-4p-s]/i.test(o.text));
}

export function looksMultiStatement(q: Resolvable): boolean {
  return (q.text.match(/\b(statement|statements)\b/gi) ?? []).length > 0 || /\bwhich of the following statements\b/i.test(q.text);
}

function truthMap(checks: OptionCheck[]): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const c of checks) map.set(norm(c.label), c.ok);
  return map;
}

function ordinaryLabels(q: Resolvable): string[] {
  return q.options
    .filter((o) => !combinedParts({ n: 0, type: "mcq", text: q.text, options: q.options, hasFigure: false }, o.label) && !isNoneOption(o.text) && !isAllOption(o.text))
    .map((o) => o.label);
}

// If per-option truths make "Both (1) & (2)", "All of the above" or "None of the above" correct, that option wins.
export function resolveCombined(q: Resolvable, checks: OptionCheck[]): string | null {
  if (checks.length === 0) return null;
  const truths = truthMap(checks);
  const ordinary = ordinaryLabels(q);
  if (ordinary.some((l) => !truths.has(l))) return null;
  const trueOnes = ordinary.filter((l) => truths.get(l));
  const fakeQ: KQuestion = { n: 0, type: "mcq", text: q.text, options: q.options, hasFigure: false };

  for (const option of q.options) {
    if (isNoneOption(option.text) && trueOnes.length === 0) return option.label;
    if (isAllOption(option.text) && trueOnes.length === ordinary.length && ordinary.length > 0) return option.label;
    const parts = combinedParts(fakeQ, option.label);
    if (parts && parts.length === trueOnes.length && parts.every((p) => trueOnes.includes(p))) return option.label;
  }
  if (trueOnes.length === 1) return trueOnes[0];
  return null;
}

type ArKind = "both_explain" | "both_not" | "a_only" | "r_only" | "a_false_r_true" | "other";

function arKind(text: string): ArKind {
  const t = text.toLowerCase();
  const bothTrue = /\bboth\b/.test(t) && /\btrue\b/.test(t);
  const explains = /\b(correct|right)\s+explanation\b/.test(t) || /\bexplains\b/.test(t);
  const notExplain = /\bnot\b.{0,24}\bexplanation\b/.test(t);
  if (bothTrue && explains && !notExplain) return "both_explain";
  if (bothTrue && notExplain) return "both_not";
  if (/\bassertion\b.{0,20}\btrue\b/.test(t) && /\breason\b.{0,20}\bfalse\b/.test(t)) return "a_only";
  if (/\bassertion\b.{0,12}\b(is\s+)?true\b/.test(t) && /\breason\b.{0,12}\bfalse\b/.test(t)) return "a_only";
  if (/\ba\b.{0,8}\btrue\b/.test(t) && /\br\b.{0,8}\bfalse\b/.test(t)) return "a_only";
  if ((/\bassertion\b.{0,20}\bfalse\b/.test(t) && /\breason\b.{0,20}\btrue\b/.test(t)) || (/\ba\b.{0,8}\bfalse\b/.test(t) && /\br\b.{0,8}\btrue\b/.test(t))) return "r_only";
  if (/\ba\s+is\s+true\b/.test(t) && /\br\s+is\s+false\b/.test(t)) return "a_only";
  return "other";
}

function statementTruth(checks: StatementCheck[], ids: string[]): boolean | null {
  for (const id of ids) {
    const hit = checks.find((c) => c.id.toLowerCase() === id.toLowerCase() || c.text?.toLowerCase().includes(id.toLowerCase()));
    if (hit) return hit.ok;
  }
  return null;
}

export function resolveAssertionReason(q: Resolvable, checks: StatementCheck[], explains: boolean | null): string | null {
  const assertion = statementTruth(checks, ["a", "assertion", "1"]);
  const reason = statementTruth(checks, ["r", "reason", "2"]);
  if (assertion === null || reason === null) return null;
  let want: ArKind;
  if (assertion && reason && explains === true) want = "both_explain";
  else if (assertion && reason) want = "both_not";
  else if (assertion && !reason) want = "a_only";
  else if (!assertion && reason) want = "r_only";
  else want = "other";

  const hits = q.options.filter((o) => arKind(o.text) === want);
  if (hits.length === 1) return hits[0].label;
  // Classic NEET order when wording is messy: 1 both+explain, 2 both not, 3 A only, 4 R only / both false.
  if (q.options.length === 4) {
    if (want === "both_explain") return q.options[0].label;
    if (want === "both_not") return q.options[1].label;
    if (want === "a_only") return q.options[2].label;
    if (want === "r_only" || (!assertion && !reason)) return q.options[3].label;
  }
  return hits[0]?.label ?? null;
}

function pairKey(left: string, right: string) {
  return `${left.toLowerCase().replace(/[^a-z0-9]/g, "")}-${right.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
}

export function resolveMatch(q: Resolvable, pairs: MatchPair[]): string | null {
  if (pairs.length === 0) return null;
  const want = new Set(pairs.map((p) => pairKey(p.left, p.right)));
  const hits: string[] = [];
  for (const option of q.options) {
    const found = [...option.text.matchAll(/\b([a-d]|[1-4]|[p-s])\s*[-–:]\s*([a-d]|[1-4]|[p-s]|i{1,3}|iv)\b/gi)];
    if (found.length === 0) continue;
    const got = new Set(found.map((m) => pairKey(m[1], m[2])));
    if (got.size === want.size && [...want].every((k) => got.has(k))) hits.push(option.label);
  }
  return hits.length === 1 ? hits[0] : null;
}

export function resolveMultiStatement(q: Resolvable, checks: StatementCheck[]): string | null {
  if (checks.length === 0) return null;
  const trueIds = checks.filter((c) => c.ok).map((c) => c.id.replace(/[^a-z0-9]/gi, "").toLowerCase());
  const hits: string[] = [];
  for (const option of q.options) {
    if (isNoneOption(option.text) && trueIds.length === 0) {
      hits.push(option.label);
      continue;
    }
    if (isAllOption(option.text) && trueIds.length === checks.length) {
      hits.push(option.label);
      continue;
    }
    const named = [...option.text.matchAll(/\b([1-9]|[a-d]|i{1,3}|iv)\b/gi)].map((m) => m[1].toLowerCase());
    if (named.length === 0) continue;
    const only = /\bonly\b/i.test(option.text) || named.length >= 1;
    if (!only) continue;
    const uniq = [...new Set(named)];
    if (uniq.length === trueIds.length && uniq.every((id) => trueIds.includes(id))) hits.push(option.label);
  }
  return hits.length === 1 ? hits[0] : null;
}

export function resolveFromWorking(
  q: Resolvable,
  working: { optionChecks: OptionCheck[]; statementChecks: StatementCheck[]; matchPairs: MatchPair[]; questionType: string; computedAnswer: string | null }
): string | null {
  if (looksAssertionReason(q) || working.questionType === "assertion_reason") {
    const explains = working.statementChecks.find((c) => /explain/i.test(c.id) || /explain/i.test(c.text ?? ""));
    const resolved = resolveAssertionReason(q, working.statementChecks, explains ? explains.ok : null);
    if (resolved) return resolved;
  }
  if (looksMatch(q) || working.questionType === "match") {
    const resolved = resolveMatch(q, working.matchPairs);
    if (resolved) return resolved;
  }
  if (looksMultiStatement(q) || working.questionType === "multi_statement") {
    const resolved = resolveMultiStatement(q, working.statementChecks);
    if (resolved) return resolved;
  }
  if (looksCombined(q) || working.questionType === "combined" || working.optionChecks.length > 0) {
    const resolved = resolveCombined(q, working.optionChecks);
    if (resolved) return resolved;
  }
  return null;
}

export function optionExists(q: Resolvable, label: string | null | undefined): boolean {
  const n = norm(label);
  return Boolean(n && optionByLabel(q, n));
}
