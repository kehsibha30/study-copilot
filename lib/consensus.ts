// Tier 2 and 3: cross-family agreement, selective escalation, honest abstention.

import type { Working } from "./working.ts";
import type { Proof } from "./verify.ts";

export type Provenance = "book" | "calculation" | "two_ways" | "needs_check";

export type KeyEntry = {
  answer: string | null;
  source: "printed" | "solved" | "best" | "unsure";
  provenance?: Provenance;
  working?: Working;
  competing?: Working[];
  book?: boolean;
  keyPage?: boolean;
  bank?: boolean;
  why?: string;
};

export type FamilySolve = {
  family: Working["family"];
  proof: Proof;
};

export function provenanceOf(entry: KeyEntry | undefined): Provenance | null {
  if (!entry) return null;
  if (entry.provenance) return entry.provenance;
  if (entry.book || entry.keyPage || entry.bank || entry.source === "printed") return "book";
  if (entry.source === "unsure" || !entry.answer) return "needs_check";
  if ((entry.source === "solved" || entry.source === "best") && !entry.working) return "two_ways";
  return entry.source === "solved" || entry.source === "best" ? "two_ways" : null;
}

export function trustBadge(provenance: Provenance | null | undefined): string | null {
  if (provenance === "book") return "From your book's key";
  if (provenance === "calculation") return "Checked by calculation";
  if (provenance === "two_ways") return "Checked two ways";
  if (provenance === "needs_check") return "Needs a quick check";
  return null;
}

function agreed(a: string | null, b: string | null) {
  return Boolean(a && b && a === b);
}

export function needsEscalation(opts: {
  a: FamilySolve | null;
  b: FamilySolve | null;
  hasFigure: boolean;
}): boolean {
  const left = opts.a?.proof.label ?? null;
  const right = opts.b?.proof.label ?? null;
  if (!left || !right) return true;
  if (left !== right) return true;
  if (opts.hasFigure && (opts.a?.proof.working.confidence === "low" || opts.b?.proof.working.confidence === "low")) return true;
  if (opts.hasFigure && opts.a?.proof.working.figureNote && opts.b?.proof.working.figureNote) {
    const x = opts.a.proof.working.figureNote.toLowerCase();
    const y = opts.b.proof.working.figureNote.toLowerCase();
    if (x && y && x !== y && !x.includes(y) && !y.includes(x)) return true;
  }
  return false;
}

export function decideAiAnswer(opts: {
  a: FamilySolve | null;
  b: FamilySolve | null;
  escalate?: FamilySolve | null;
  twoFamilies: boolean;
}): KeyEntry {
  const a = opts.a?.proof ?? null;
  const b = opts.b?.proof ?? null;
  const e = opts.escalate?.proof ?? null;
  const workings = [opts.a?.proof.working, opts.b?.proof.working, opts.escalate?.proof.working].filter((w): w is Working => Boolean(w));
  const competing = workings.filter((w, i, all) => all.findIndex((x) => x.matchedOption === w.matchedOption && x.short === w.short) === i);

  if (a?.byCalculation && b?.byCalculation && a.label && b.label && a.label !== b.label) {
    return {
      answer: null,
      source: "unsure",
      provenance: "needs_check",
      why: "Two calculations do not agree, so this needs a quick check.",
      competing: competing.slice(0, 3),
      working: a.working,
    };
  }
  if (a?.byCalculation && a.label) {
    return {
      answer: a.label,
      source: "solved",
      provenance: "calculation",
      working: a.working,
    };
  }
  if (b?.byCalculation && b.label) {
    return {
      answer: b.label,
      source: "solved",
      provenance: "calculation",
      working: b.working,
    };
  }

  if (agreed(a?.label ?? null, b?.label ?? null) && a?.label) {
    return {
      answer: a.label,
      source: "solved",
      provenance: "two_ways",
      working: a.working.steps.length >= (b?.working.steps.length ?? 0) ? a.working : b!.working,
    };
  }

  if (e?.label && (e.label === a?.label || e.label === b?.label || e.byCalculation || e.byLogic)) {
    const winner = e.label === a?.label ? a : e.label === b?.label ? b : e;
    return {
      answer: e.label,
      source: "best",
      provenance: e.byCalculation ? "calculation" : "two_ways",
      working: winner?.working ?? e.working,
    };
  }

  return {
    answer: null,
    source: "unsure",
    provenance: "needs_check",
    why: "Two workings do not agree, so this needs a quick check.",
    competing: competing.slice(0, 3),
    working: a?.working ?? b?.working,
  };
}

export function aiOnly(entry: KeyEntry | undefined): boolean {
  if (!entry) return true;
  if (entry.source === "printed" || entry.book || entry.keyPage || entry.bank) return false;
  return true;
}

// Recheck every AI-only answer, including ones the student happened to match.
export function shouldRecheck(entry: KeyEntry | undefined): boolean {
  if (!aiOnly(entry)) return false;
  if (entry?.provenance === "calculation" || entry?.provenance === "book") return false;
  if (entry?.provenance === "two_ways" && entry.answer) return false;
  return true;
}
