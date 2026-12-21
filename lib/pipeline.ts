import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import { askJson, RefusalError, StepError } from "./claude";
import { askModelJson } from "./ask";
import { norm } from "./grade";
import { pageOf, pagesOf } from "./pages";
import { combinedParts, matchKeyPage } from "./keycore";
import { lookupBank, mayFeedBank, saveToBank } from "./bank";
import { mergeSameQuestion } from "./merge";
import { appUrl, INTERNAL_HEADER, internalToken } from "./auth";
import { STALE_MS, listPapers, loadPaper, readUpload, updatePaper, updatePaperIf, type Idea, type KeyEntry, type MistakeNote, type Paper, type Question, type StepName } from "./store";
import { WorkingBatchSchema, parseWorkingBatch, type Working } from "./working";
import { proveWorking } from "./verify";
import { crossFamilyReady, type Job } from "./models";
import { decideAiAnswer, needsEscalation, shouldRecheck, type FamilySolve } from "./consensus";

type Content = Anthropic.Beta.BetaContentBlockParam[];

// ---------- one background job per paper, never two ----------
// The lock lives on the paper in the database (running.job), not in memory: on the hosted version each
// request can land on a different server, so only the database knows whether a step is in progress.
// Each step is its own request (the host stops a request after 5 minutes; the longest step seen is about
// 3), and the next step is started by a call back to /continue.


export function isRunning(p: Paper) {
  return Boolean(p.running?.job) && Date.now() - Date.parse(p.running!.startedAt) < STALE_MS;
}

// Shows "starting" on the screen straight away, before the background job has claimed the paper.
export function queueNext(p: Paper) {
  const step = nextStep(p);
  if (step && !isRunning(p)) p.running = { step, startedAt: new Date().toISOString(), label: LABELS[step] };
}

export function nextStep(p: Paper): StepName | null {
  if (!p.questions) return "read";
  // Poor pages: nothing is spent on solving until the student chooses to carry on (submitting also carries on).
  if (!p.key) return p.qualityHold === "waiting" ? null : "solve";
  // After the student submits, every AI-only answer is checked again, including ones he happened to match.
  if (p.answersSubmitted && !p.rechecked && !p.analysed) return "recheck";
  // Tagging runs just before the mistakes are grouped, so a paper nobody finishes costs nothing extra.
  if (p.answersSubmitted && !p.analysed) return p.tagged ? "analyse" : "tag";
  return null;
}

const LABELS: Record<StepName, string> = {
  read: "Reading your paper and finding the questions",
  solve: "Working out the answers",
  recheck: "Checking every answer that did not come from a key",
  tag: "Sorting the questions by subject and topic",
  analyse: "Grouping your mistakes by idea",
};

// Does the one step the paper needs next and records a clear error if it fails, then hands the step after
// that to a fresh request. Safe to call any number of times: only the call that claims the paper runs.
export async function advance(id: string): Promise<void> {
  const job = Math.random().toString(36).slice(2, 12);
  let step: StepName | null = null;
  const { paper: claimed, changed } = await updatePaperIf(id, (p) => {
    const next = nextStep(p);
    if (!next || isRunning(p)) return false;
    delete p.error;
    p.running = { step: next, startedAt: new Date().toISOString(), label: LABELS[next], job };
    step = next;
    return true;
  });
  if (!changed || !step) return;
  const current: StepName = step;
  try {
    if (current === "read") await readPaper(claimed);
    else if (current === "solve") await solvePaper(claimed);
    else if (current === "recheck") await recheckPaper(claimed);
    else if (current === "tag") await tagPaper(claimed);
    else await analysePaper(claimed);
  } catch (error) {
    const known = error instanceof StepError;
    if (!known) console.error(`[paper ${id}] step ${current} failed`, error);
    await updatePaper(id, (p) => {
      if (p.running?.job === job) delete p.running;
      p.error = {
        step: current,
        at: new Date().toISOString(),
        message: known
          ? (error as Error).message
          : "Something went wrong on our side. Your paper is saved. Continue to try again.",
      };
    });
    return;
  }
  const done = await updatePaper(id, (p) => {
    if (p.running?.job === job) delete p.running;
    queueNext(p);
  });
  if (nextStep(done)) await chain(id);
}

// Starts the next step in a new request, so no single request runs past the host's time limit.
async function chain(id: string) {
  const base = appUrl();
  try {
    const res = await fetch(`${base}/api/papers/${id}/continue`, {
      method: "POST",
      headers: { [INTERNAL_HEADER]: await internalToken() },
    });
    if (!res.ok) throw new Error(`continue answered ${res.status}`);
  } catch (error) {
    console.error(`[paper ${id}] could not start the next step via ${base}`, error);
    await updatePaper(id, (p) => {
      if (p.running?.job) return;
      delete p.running;
      p.error = { step: nextStep(p) ?? "read", at: new Date().toISOString(), message: "This stopped partway. Your paper and answers are saved." };
    });
  }
}

// A paper that needs work but has no live job is marked as stopped, so the screen shows "Continue"
// instead of a spinner that never ends. Viewing never starts work.
export async function markIfStalled(paper: Paper): Promise<Paper> {
  if (paper.error || !nextStep(paper) || isRunning(paper)) return paper;
  const since = Date.parse(paper.running?.startedAt ?? paper.createdAt);
  // A step that was queued but never claimed: give the background request time to start.
  if (Date.now() - since < 45_000) return paper;
  return await updatePaper(paper.id, (p) => {
    if (p.error || !nextStep(p) || isRunning(p)) return;
    const step = nextStep(p) ?? "read";
    delete p.running;
    p.error = { step, at: new Date().toISOString(), message: "This stopped partway. Your paper and answers are saved." };
  });
}

// ---------- the paper itself, sent the same way every time so it is cached ----------

// cache: true marks the paper for reuse by later calls of the same kind. It costs a little more on the
// first call, so it is only switched on where several calls follow each other (the solving step).
async function paperBlocks(paper: Paper, cache = false): Promise<Content> {
  const pages = await Promise.all(paper.files.map((f) => readUpload(paper.id, f.stored)));
  const blocks: Content = paper.files.map((f, i) => {
    const data = pages[i].toString("base64");
    if (f.mime === "application/pdf") {
      return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
    }
    return {
      type: "image",
      source: { type: "base64", media_type: f.mime as "image/jpeg" | "image/png" | "image/webp" | "image/gif", data },
    };
  });
  const last = blocks[blocks.length - 1];
  if (cache && last && (last.type === "document" || last.type === "image")) last.cache_control = { type: "ephemeral" };
  return blocks;
}

// ---------- step 1: read ----------

const ReadSchema = z.object({
  title: z.string(),
  questions: z.array(
    z.object({
      n: z.number(),
      section: z.string(),
      type: z.enum(["mcq", "written"]),
      text: z.string(),
      options: z.array(z.object({ label: z.string(), text: z.string() })),
      has_figure: z.boolean(),
      figure_description: z.string().optional().nullable(),
      page: z.number(),
      marked_answer: z.string().nullable(),
      cut_off: z.boolean(),
    })
  ),
  printed_key: z.array(z.object({ n: z.number(), answer: z.string() })),
  page_problems: z.array(z.object({ page: z.number(), problem: z.string() })),
});

const READ_PROMPT = `This is a test paper a student uploaded (a PDF, or photos of the pages in order).

List every question on it, in order.

Photos may overlap, or show the same page more than once. If a question appears on more than one photo, list it once for each photo it appears on, with its own page number, and read each copy on its own.

For each question:
- n: the question number printed on the paper.
- section: the subject or section heading it sits under (for example "Physics"). Use "" if there is none.
- type: "mcq" if it has options to choose from, otherwise "written".
- text: the full question, word for word. Write maths in plain text (x^2, 3/4, 10^-5, sqrt(2)). If a figure, table or graph is part of the question, still copy the printed words.
- options: each option's label exactly as printed, without brackets or dots ("1", "2" or "A", "B"), and its text. If an option is a picture, use the text "(picture)". Empty list for written questions.
- has_figure: true if the question or any option depends on a figure, diagram, table or graph.
- figure_description: if has_figure is true, describe the figure, graph, table or picture options in plain words a later solver can use (shapes, labels, arrows, readings, which option is which). Otherwise "".
- page: the page (or photo) number it is on, counting from 1.
- marked_answer: the option label the student has marked on the paper for this question (a tick, a circle, a filled bubble, a handwritten letter or number next to it, or highlighter pen over one option). null if nothing is marked or you are not sure. A smear of highlighter that runs across several options or several questions is not an answer. Do not guess.
- cut_off: true if part of the question or its options is cut off, covered or too blurry to read fully.

printed_key: only if the paper itself prints an answer key, list each question number with its answer label. Otherwise an empty list. Never work out answers yourself here.

page_problems: for any page that is cut off at an edge, blurry or badly lit so that something cannot be read, give the page number and one short plain sentence saying what is wrong. Otherwise an empty list.

title: a short name for this paper taken from its heading, at most 8 words (for example "Periodic Test 1, Maths, Class 8").`;

// "SECTION-A : PHYSICS" -> "Physics"
function tidySection(raw: string) {
  const name = raw.replace(/^\s*section\s*[-–]?\s*[a-z0-9]+\s*[:\-–]\s*/i, "").trim();
  if (name && name === name.toUpperCase()) {
    return name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return name;
}

async function readPaper(paper: Paper) {
  const out = await askJson({
    paperId: paper.id,
    job: "read",
    step: "read",
    schema: ReadSchema,
    effort: "medium",
    content: [...(await paperBlocks(paper)), { type: "text", text: READ_PROMPT }],
  });

  const questions: Question[] = [];
  for (const q of mergeSameQuestion(out.questions)) {
    const options = q.options.map((o) => ({ label: norm(o.label), text: o.text.trim() })).filter((o) => o.label);
    const type = q.type === "mcq" && options.length >= 2 ? "mcq" : "written";
    const marked = norm(q.marked_answer);
    questions.push({
      n: q.n,
      section: tidySection(q.section),
      type,
      text: q.text.trim(),
      options: type === "mcq" ? options : [],
      hasFigure: q.has_figure,
      figureDescription: q.figure_description?.trim() || undefined,
      page: q.page,
      markedAnswer: type === "mcq" && options.some((o) => o.label === marked) ? marked : null,
      cutOff: q.cut_off,
    });
  }
  if (questions.length === 0) {
    throw new StepError("We could not find any questions in this file. Check that it is a test paper and that the pages are clear, then upload it again.");
  }

  const printedKey: Record<string, string> = {};
  for (const k of out.printed_key) {
    const q = questions.find((x) => x.n === k.n);
    const label = norm(k.answer);
    if (q && q.options.some((o) => o.label === label)) printedKey[String(k.n)] = label;
  }

  await updatePaper(paper.id, (p) => {
    p.title = out.title.trim() || p.title;
    p.questions = questions;
    p.printedKey = printedKey;
    p.pageProblems = out.page_problems;
    // Decision 20 Nov 2026: a page the reader says it cannot read, or several cut-off questions, pauses the paid
    // solving until the student chooses to carry on (or uploads clearer photos).
    const cutCount = questions.filter((q) => q.cutOff).length;
    if (out.page_problems.length > 0 || cutCount >= 3) p.qualityHold = "waiting";
    // Answers found on the paper are filled in for the student to check.
    for (const q of questions) {
      if (q.markedAnswer && !p.answers[String(q.n)]) p.answers[String(q.n)] = q.markedAnswer;
    }
  });

  // An answer key page added at upload is read now, before anything is spent on solving.
  if (paper.keyFiles?.length) {
    try {
      await applyKeyPage(paper.id);
    } catch (error) {
      console.error(`[paper ${paper.id}] could not read the key page`, error);
      await updatePaper(paper.id, (p) => {
        p.keyNote = "We could not read the answer key page. Add it again from the parent section, or carry on without it.";
      });
    }
  }
  // A key printed on the paper is vouched for, so its answers are saved for repeated questions.
  if (Object.keys(printedKey).length > 0) {
    try {
      await saveToBank({ ...paper, questions }, printedKey, 1);
    } catch (error) {
      console.error(`[paper ${paper.id}] could not save printed answers`, error);
    }
  }

  // Every paper gets a second, marks-only look (about 1.5 cents). Where the two looks give different marks the
  // student is asked; where one finds a mark and the other does not, the mark is kept. First found on 14 Nov 2026:
  // the same marked paper came back with 10, 11, 11, then 0 marks on four reads.
  if (questions.some((q) => q.type === "mcq")) {
    try {
      await crossCheckMarks(paper.id);
    } catch (error) {
      // The paper is read; a failed second look only means less cross-checking.
      console.error(`[paper ${paper.id}] second look for marks failed`, error);
    }
  }
}

// ---------- answer key page (optional, added by a parent) ----------

const KeyPageSchema = z.object({ answers: z.array(z.object({ n: z.number(), answer: z.string() })) });

// Reads the key page(s) and lays the answers onto the paper's questions. Key-page answers outrank every AI answer
// and are never shown to the solving calls. A book answer a parent entered is never overwritten.
// Returns a plain sentence saying how many questions matched.
export async function applyKeyPage(id: string): Promise<string> {
  const paper = await loadPaper(id);
  if (!paper?.questions) throw new StepError("This paper is still being read.");
  if (!paper.keyFiles?.length) throw new StepError("There is no answer key page on this paper yet.");
  const blocks: Content = await Promise.all(
    paper.keyFiles.map(async (f) => {
      const data = (await readUpload(paper.id, f.stored)).toString("base64");
      return f.mime === "application/pdf"
        ? ({ type: "document", source: { type: "base64", media_type: "application/pdf", data } } as const)
        : ({ type: "image", source: { type: "base64", media_type: f.mime as "image/jpeg" | "image/png" | "image/webp", data } } as const);
    })
  );
  const out = await askJson({
    paperId: id,
    job: "read",
    step: "read-key",
    schema: KeyPageSchema,
    effort: "low",
    content: [
      ...blocks,
      {
        type: "text",
        text: `This is the answer key for a school test paper (photos or a PDF). List every question number with its answer exactly as printed, as the option label without brackets ("1", "2" or "A", "B"). Skip any entry you cannot read. Do not solve anything and do not guess.`,
      },
    ],
  });
  const m = matchKeyPage(paper.questions, out.answers);
  const sentence =
    m.matched === 0
      ? "We could not match any answers on that key page to this paper's questions. Check that it is the right key and the photo is clear."
      : `Matched ${m.matched} of ${m.total} questions to the answer key.`;
  const after = await updatePaper(id, (p) => {
    p.keyNote = sentence;
    p.printedKey = { ...(p.printedKey ?? {}) };
    for (const [n, label] of Object.entries(m.labels)) {
      p.printedKey[n] = label;
      if (p.key) {
        if (p.key[n]?.book) continue;
        p.key[n] = { answer: label, source: "printed", keyPage: true, provenance: "book", working: p.key[n]?.working };
        const note = p.notes?.find((x) => x.n === Number(n));
        if (note) {
          delete note.disputed;
          note.aiAnswer = null;
        }
      }
    }
    // Late key: grading already changes by itself; regrouping costs money, so only offer it.
    if (m.matched > 0 && p.analysed) p.regroupOffer = true;
  });
  if (m.matched > 0 && mayFeedBank(after)) {
    try {
      await saveToBank(after, m.labels, 2);
    } catch (error) {
      console.error(`[paper ${id}] could not save key page answers`, error);
    }
  }
  return sentence;
}

const MarksSchema = z.object({ marks: z.array(z.object({ n: z.number(), answer: z.string() })) });

async function askMarks(paper: Paper): Promise<Map<number, string>> {
  const mcq = (paper.questions ?? []).filter((q) => q.type === "mcq");
  const out = await askJson({
    paperId: paper.id,
    job: "read",
    step: "read-marks",
    schema: MarksSchema,
    effort: "medium",
    content: [
      ...(await paperBlocks(paper)),
      {
        type: "text",
        text: `This is a test paper a student may have marked their answers on: a tick, a circle, a filled bubble, a handwritten letter or number, or highlighter pen over one option.

Go through questions ${mcq[0].n} to ${mcq[mcq.length - 1].n}, page by page. For each question where exactly one option is clearly marked by the student, give:
- n: the question number.
- answer: the label of the marked option exactly as printed, without brackets ("1", "2" or "A", "B").

Leave out every question with no mark, with more than one option marked, or where you are not sure. A smear of highlighter that runs across several options or several questions is not an answer. A highlighted or circled question number alone is not an answer. The printed answer key, if the paper has one, is not the student's marks. Do not solve any question.`,
      },
    ],
  });
  const found = new Map<number, string>();
  for (const m of out.marks) {
    const q = mcq.find((x) => x.n === m.n);
    const label = norm(m.answer);
    if (q && q.options.some((o) => o.label === label)) found.set(q.n, label);
  }
  return found;
}

// Looks at the paper only for the student's own marks, and fills in the ones found where no answer is chosen yet.
// Returns how many it found. Never solves a question. (The "Look again" button.)
export async function lookForMarks(id: string): Promise<number> {
  const paper = await loadPaper(id);
  if (!paper?.questions) throw new StepError("This paper is still being read.");
  if (paper.answersSubmitted) return 0;
  await updatePaper(id, (p) => {
    p.marksLooks = (p.marksLooks ?? 0) + 1;
  });
  const marks = await askMarks(paper);
  let found = 0;
  await updatePaper(id, (p) => {
    for (const [n, label] of marks) {
      const q = p.questions?.find((x) => x.n === n);
      if (!q) continue;
      q.markedAnswer = label;
      found++;
      if (!p.answersSubmitted && !p.answers[String(q.n)]) p.answers[String(q.n)] = label;
    }
  });
  return found;
}

// The second look made on every paper. Compares it with the first read:
// - same mark, or only one look found a mark: kept (a mark found once is used; the student checks the grid anyway)
// - two different marks: the answer is cleared and the question is flagged, so the student picks.
async function crossCheckMarks(id: string): Promise<void> {
  const paper = await loadPaper(id);
  if (!paper?.questions || paper.answersSubmitted) return;
  await updatePaper(id, (p) => {
    p.marksLooks = (p.marksLooks ?? 0) + 1;
  });
  const second = await askMarks(paper);
  await updatePaper(id, (p) => {
    for (const q of p.questions ?? []) {
      if (q.type !== "mcq") continue;
      const other = second.get(q.n);
      if (!other) continue;
      if (!q.markedAnswer) {
        q.markedAnswer = other;
        if (!p.answers[String(q.n)]) p.answers[String(q.n)] = other;
      } else if (q.markedAnswer !== other) {
        if (p.answers[String(q.n)] === q.markedAnswer) delete p.answers[String(q.n)];
        q.markedAnswer = null;
        q.markDoubt = true;
      }
    }
  });
}

// ---------- step 2: answer key (printed if the paper has one, otherwise solved twice) ----------

const SOLVE_A = "Work out your own answer to each one first, with the steps, then find the option that matches it.";
const SOLVE_B = "For each one, test every option against the question and rule out the ones that cannot be right. Still write the steps.";

function questionBrief(q: Question) {
  const options = q.options.map((o) => `  ${o.label}. ${o.text}`).join("\n");
  const figure = q.figureDescription ? `\nFigure: ${q.figureDescription}` : q.hasFigure ? "\nThis question has a figure on the page. Read it carefully." : "";
  return `Question ${q.n}${q.section ? ` [${q.section}]` : ""}:\n${q.text}${figure}\nOptions:\n${options}`;
}

function solvePrompt(qs: Question[], approach: string, extra = "") {
  return `Using the paper above, work out these questions. Do not give a bare option letter.

${approach}
Read any figure from the page itself.${extra}
The pages may carry a student's own ticks, circles or highlighter. Those are the student's answers and may be wrong. Take no account of them.

Questions:
${qs.map(questionBrief).join("\n\n")}

For each question give:
- n: the question number.
- question_type: numeric, combined, assertion_reason, match, multi_statement, figure, recall, or other.
- steps: 3 to 7 short steps a Class 8 or 9 student can follow. Plain sentences. Maths in plain text. Never skip the working.
- computed_answer: your own answer in words or a number, before you look at the options. For a calculation, include the unit.
- expression: for a calculation, the expression to evaluate (for example "12/3" or "2*3.14*7"). Otherwise null.
- unit: the unit of that result, or null.
- option_checks: for every option, label and ok true or false.
- statement_checks: for assertion-reason, match or multi-statement, each atomic statement with id (A, R, 1, 2, explain) and ok true or false.
- match_pairs: for match-the-following, each pair {left, right}. Otherwise an empty list.
- matched_option: the option label that matches your working, without brackets.
- confidence: high, medium or low.
- figure_note: one sentence saying what you read in the figure, or null.

Never invent a figure or an option that is not on the page.`;
}

function familyOf(job: Job): Working["family"] {
  if (job === "solve_cross") return crossFamilyReady() ? "gemini" : "fallback";
  if (job === "escalate" || job === "recheck") return "escalate";
  return "claude";
}

function chunkQuestions(qs: Question[], size: number): Question[][] {
  const out: Question[][] = [];
  for (let i = 0; i < qs.length; i += size) out.push(qs.slice(i, i + size));
  return out;
}

async function blocksFor(paper: Paper, qs: Question[], cache = false): Promise<Content> {
  const focused = qs.some((q) => q.hasFigure || q.options.some((o) => /^\(?picture\)?$/i.test(o.text.trim())));
  if (!focused) return paperBlocks(paper, cache);
  try {
    const pages = [...new Set(qs.flatMap((q) => (q.cutOff ? [q.page, q.page + 1] : [q.page])))];
    const blocks = await pagesOf(paper, pages);
    return blocks.length > 0 ? blocks : paperBlocks(paper, cache);
  } catch (error) {
    console.error(`[paper ${paper.id}] could not cut out pages; sending the whole paper`, error);
    return paperBlocks(paper, cache);
  }
}

async function runWorkingPass(
  paper: Paper,
  qs: Question[],
  job: Job,
  name: string,
  approach: string,
  extra = ""
): Promise<Map<number, Working>> {
  const got = new Map<number, Working>();
  if (qs.length === 0) return got;
  try {
    const out = await askModelJson({
      paperId: paper.id,
      job,
      step: name,
      schema: WorkingBatchSchema,
      effort: "high",
      content: [...(await blocksFor(paper, qs, job === "solve")), { type: "text", text: solvePrompt(qs, approach, extra) }],
    });
    for (const working of parseWorkingBatch(out, familyOf(job))) {
      if (qs.some((q) => q.n === working.n)) got.set(working.n, working);
    }
  } catch (error) {
    if (!(error instanceof RefusalError)) throw error;
    console.error(`[paper ${paper.id}] ${name} declined (${error.category ?? "no category"})`);
  }
  return got;
}

function proofsFrom(qs: Question[], found: Map<number, Working>, family: Working["family"]): Map<number, FamilySolve> {
  const out = new Map<number, FamilySolve>();
  for (const q of qs) {
    const working = found.get(q.n);
    if (!working) continue;
    out.set(q.n, { family, proof: proveWorking(q, working) });
  }
  return out;
}

async function solvePaper(paper: Paper) {
  const questions = paper.questions ?? [];
  const mcq = questions.filter((q) => q.type === "mcq");
  const printed = paper.printedKey ?? {};
  const key: Record<string, KeyEntry> = {};
  for (const q of mcq) {
    if (printed[String(q.n)]) {
      key[String(q.n)] = { answer: printed[String(q.n)], source: "printed", provenance: "book", ...(paper.keyFiles?.length ? { keyPage: true } : {}) };
    }
  }
  const needing = mcq.filter((q) => !printed[String(q.n)]);
  try {
    const saved = await lookupBank(needing);
    for (const q of needing) {
      const hit = saved.get(q.n);
      if (hit) key[String(q.n)] = { answer: hit.label, source: "printed", provenance: "book", bank: true, bankFrom: hit.from };
    }
  } catch (error) {
    console.error(`[paper ${paper.id}] saved answers could not be looked up`, error);
  }

  const keyed = mcq.filter((q) => key[String(q.n)]);
  const toSolve = mcq.filter((q) => !key[String(q.n)]);
  const twoFamilies = crossFamilyReady();
  const work: Record<string, Record<string, Working>> = { ...(paper.solveWork ?? {}) };

  const runChunks = async (qs: Question[], job: Job, prefix: string, approach: string, size: number) => {
    const chunks = chunkQuestions(qs, size);
    const found = new Map<number, Working>();
    for (let i = 0; i < chunks.length; i++) {
      const name = `${prefix}-${i + 1}`;
      if (work[name]) {
        for (const [n, w] of Object.entries(work[name])) found.set(Number(n), w);
        continue;
      }
      await updatePaper(paper.id, (p) => {
        if (p.running) p.running.label = `Working out the answers with steps (${prefix} ${i + 1} of ${chunks.length})`;
      });
      const part = await runWorkingPass(paper, chunks[i], job, name, approach);
      const stored: Record<string, Working> = {};
      for (const [n, w] of part) {
        found.set(n, w);
        stored[String(n)] = w;
      }
      work[name] = stored;
      await updatePaper(paper.id, (p) => {
        p.solveWork = work;
      });
    }
    return found;
  };

  // Even when a key is present, write working so the student can check the method.
  if (keyed.length > 0) {
    const figures = keyed.filter((q) => q.hasFigure);
    const text = keyed.filter((q) => !q.hasFigure);
    const keyedWork = new Map<number, Working>([
      ...(await runChunks(text, "solve", "work-key-text", SOLVE_A, 8)),
      ...(await runChunks(figures, figures.length ? "solve_figure" : "solve", "work-key-fig", SOLVE_A, 3)),
    ]);
    for (const q of keyed) {
      const w = keyedWork.get(q.n);
      if (w && key[String(q.n)]) key[String(q.n)] = { ...key[String(q.n)], working: proveWorking(q, w).working };
    }
  }

  if (toSolve.length > 0) {
    const figures = toSolve.filter((q) => q.hasFigure);
    const text = toSolve.filter((q) => !q.hasFigure);
    const firstJob: Job = "solve";
    const figureJob: Job = "solve_figure";
    const aText = await runChunks(text, firstJob, "solve-a-text", SOLVE_A, 8);
    const aFig = await runChunks(figures, figureJob, "solve-a-fig", SOLVE_A, 1);
    const aFound = new Map<number, Working>([...aText, ...aFig]);
    const bJob: Job = twoFamilies ? "solve_cross" : "solve";
    const bText = await runChunks(text, bJob, "solve-b-text", SOLVE_B, 8);
    const bFig = await runChunks(figures, twoFamilies ? "solve_cross" : figureJob, "solve-b-fig", SOLVE_B, 1);
    const bFound = new Map<number, Working>([...bText, ...bFig]);
    const aProofs = proofsFrom(toSolve, aFound, "claude");
    const bProofs = proofsFrom(toSolve, bFound, twoFamilies ? "gemini" : "fallback");

    const escalateQs = toSolve.filter((q) => needsEscalation({ a: aProofs.get(q.n) ?? null, b: bProofs.get(q.n) ?? null, hasFigure: q.hasFigure }));
    const eFound = escalateQs.length > 0 ? await runChunks(escalateQs, "escalate", "solve-esc", SOLVE_A, 4) : new Map<number, Working>();
    const eProofs = proofsFrom(escalateQs, eFound, "escalate");

    for (const q of toSolve) {
      key[String(q.n)] = decideAiAnswer({
        a: aProofs.get(q.n) ?? null,
        b: bProofs.get(q.n) ?? null,
        escalate: eProofs.get(q.n) ?? null,
        twoFamilies,
      });
    }
  }

  await updatePaper(paper.id, (p) => {
    p.key = key;
    p.solveWork = work;
  });
}

// ---------- step 2b: check every AI-only answer, including ones the student happened to match ----------
// The old re-check only looked where the student disagreed with the cheap key. A wrong key that matched a
// wrong student answer was never seen again. Printed keys are never touched here.

const RECHECK_CAP_USD = 0.25;
const RECHECK_EXTRA = "\nOptions may be drawn as pictures (flipped, mirrored or rotated text and shapes). Read those from the page itself, and check each one carefully.";

async function recheckPaper(paper: Paper) {
  const key: Record<string, KeyEntry> = { ...(paper.key ?? {}) };
  const candidates = (paper.questions ?? []).filter((q) => {
    if (q.type !== "mcq" || q.options.length < 2 || paper.reported.includes(q.n)) return false;
    return shouldRecheck(key[String(q.n)]);
  });

  let spent = 0;
  if (candidates.length > 0) {
    const found = new Map<number, Working>();
    const chunks = chunkQuestions(candidates, 6);
    for (let i = 0; i < chunks.length && spent < RECHECK_CAP_USD; i++) {
      try {
        const out = await askModelJson({
          paperId: paper.id,
          job: "recheck",
          step: `recheck-${i + 1}`,
          schema: WorkingBatchSchema,
          effort: "high",
          content: [...(await blocksFor(paper, chunks[i])), { type: "text", text: solvePrompt(chunks[i], SOLVE_A, RECHECK_EXTRA) }],
          onCost: (usd) => {
            spent += usd;
          },
        });
        for (const working of parseWorkingBatch(out, "escalate")) found.set(working.n, working);
      } catch (error) {
        if (!(error instanceof RefusalError)) throw error;
        console.error(`[paper ${paper.id}] recheck-${i + 1} declined (${error.category ?? "no category"})`);
      }
    }
    await updatePaper(paper.id, (p) => {
      p.cost.usd = Number((p.cost.usd + spent).toFixed(5));
      p.cost.calls += 1;
    });

    for (const q of candidates) {
      const working = found.get(q.n);
      if (!working) continue;
      const proof = proveWorking(q, working);
      const current = key[String(q.n)];
      const previous: FamilySolve | null = current?.working
        ? { family: current.working.family, proof: proveWorking(q, current.working) }
        : current?.answer
          ? { family: "claude", proof: { label: current.answer, byCalculation: current.provenance === "calculation", byLogic: false, working: current.working ?? working } }
          : null;
      key[String(q.n)] = decideAiAnswer({
        a: previous,
        b: { family: "escalate", proof },
        escalate: { family: "escalate", proof },
        twoFamilies: true,
      });
    }
  }

  await updatePaper(paper.id, (p) => {
    p.key = key;
    p.rechecked = true;
  });
}

// ---------- step 3: subject and topic for every question ----------

export const SUBJECTS = ["Physics", "Chemistry", "Biology", "Maths", "Mental ability", "Other"] as const;

const TagSchema = z.object({
  tags: z.array(z.object({ n: z.number(), subject: z.enum(SUBJECTS), topic: z.string() })),
});

// Papers that count towards the student's record (not this one, not test runs).
async function otherPapers(id: string): Promise<Paper[]> {
  return (await listPapers()).filter((p) => p.id !== id && !p.excluded);
}

// Works from the question text alone, so it does not pay to re-read the paper.
async function tagPaper(paper: Paper) {
  const mcq = (paper.questions ?? []).filter((q) => q.type === "mcq");
  const known = new Map<string, Map<string, string>>(); // subject -> lower-case topic -> topic as first written
  for (const other of await otherPapers(paper.id)) {
    for (const q of other.questions ?? []) {
      if (!q.subject || !q.topic) continue;
      const topics = known.get(q.subject) ?? new Map<string, string>();
      if (!topics.has(q.topic.toLowerCase())) topics.set(q.topic.toLowerCase(), q.topic);
      known.set(q.subject, topics);
    }
  }
  const tags = new Map<number, { subject: string; topic: string }>();
  if (mcq.length > 0) {
    const knownList = [...known.entries()].map(([s, t]) => `${s}: ${[...t.values()].join("; ")}`).join("\n");
    const list = mcq.map((q) => `${q.n}. ${q.section ? `[${q.section}] ` : ""}${q.text.slice(0, 300)}`).join("\n");
    try {
      const out = await askJson({
        paperId: paper.id,
        job: "read",
        step: "tag",
        schema: TagSchema,
        effort: "low",
        content: [
          {
            type: "text",
            text: `These are questions from a school test paper. For each one give:
- n: the question number.
- subject: Physics, Chemistry, Biology, Maths, Mental ability (reasoning and puzzles), or Other.
- topic: the chapter it belongs to, named the way a school textbook names it, in at most 4 words (for example "Light", "Acids, Bases and Salts", "Linear Equations"). Name the chapter, not the detail asked.
${knownList ? `\nTopic names already used for this student. Use one of these, spelled exactly the same, whenever it is the same chapter:\n${knownList}\n` : ""}
Questions:
${list}`,
          },
        ],
      });
      for (const t of out.tags) {
        const topic = t.topic.trim().slice(0, 60);
        if (!topic) continue;
        tags.set(t.n, { subject: t.subject, topic: known.get(t.subject)?.get(topic.toLowerCase()) ?? topic });
      }
    } catch (error) {
      // If the AI declines, the paper carries on; its questions show under "Not sorted yet".
      if (!(error instanceof RefusalError)) throw error;
      console.error(`[paper ${paper.id}] tagging declined (${error.category ?? "no category"})`);
    }
  }
  await updatePaper(paper.id, (p) => {
    for (const q of p.questions ?? []) {
      const t = tags.get(q.n);
      if (t) {
        q.subject = t.subject;
        q.topic = t.topic;
      }
    }
    p.tagged = true;
  });
}

// ---------- step 4: group the mistakes by idea ----------

const AnalyseSchema = z.object({
  mistakes: z.array(
    z.object({
      n: z.number(),
      why_key_right: z.string(),
      also_acceptable: z.boolean(),
      idea: z.string(),
      why_tempting: z.string(),
    })
  ),
  ideas: z.array(z.object({ name: z.string(), explain: z.string(), questions: z.array(z.number()) })),
});

const AlsoRightSchema = z.object({ accepted: z.boolean() });

// With no printed key, "we say (1), the student said Both (1) and (2)" is the case where our own answer is
// most likely to differ from the book's. Each extra part of the student's option is judged on its own, without
// the other options in view. If every part would be accepted in a school book, the question is not counted.
// Found on 14 Nov 2026: "reversible change" against "both reversible and physical", which a printed key accepts.
async function studentChoiceAlsoRight(paper: Paper, q: Question): Promise<boolean> {
  const entry = paper.key?.[String(q.n)];
  if ((entry?.source !== "solved" && entry?.source !== "best") || !entry.answer) return false;
  const parts = combinedParts(q, norm(paper.answers[String(q.n)]));
  const ours = norm(entry.answer);
  if (!parts || !parts.includes(ours)) return false;
  const page = await pageOf(paper, q);
  for (const label of parts.filter((l) => l !== ours)) {
    const option = q.options.find((o) => o.label === label);
    if (!option) return false;
    try {
      const out = await askJson({
        paperId: paper.id,
        job: "analyse",
        step: `also-right-${q.n}-${label}`,
        schema: AlsoRightSchema,
        effort: "medium",
        content: [
          ...page,
          {
            type: "text",
            text: `A school test question, and one proposed answer to it.

Question: ${q.text}${q.hasFigure ? "\n(The question's figure is on the page provided.)" : ""}
Proposed answer: ${option.text}

accepted: would school textbooks and coaching material at this class level accept the proposed answer as a correct answer to this question? Judge by how the topic is commonly taught at school, even if a stricter reading would add exceptions. true if it would be accepted, false if it is wrong or is not what is taught.`,
          },
        ],
      });
      if (!out.accepted) return false;
    } catch (error) {
      // If the check is declined we cannot be sure, and unsure means not counted.
      if (!(error instanceof RefusalError)) throw error;
      console.error(`[paper ${paper.id}] also-right check for question ${q.n} declined (${error.category ?? "no category"})`);
    }
  }
  return true;
}

// The AI's own answer to each question the student got wrong against a printed key, worked out in a call that is
// told neither the student's choice nor the key. If it differs from the printed key the question is not counted.
// Before 14 Nov 2026 this was asked inside the grouping call, which is told "the student chose X": on one run it
// gave the student's choice back for all three wrong questions, so every mistake on the paper was thrown out.
async function ownAnswers(paper: Paper, wrong: Question[]): Promise<Map<number, string>> {
  const own = new Map<number, string>();
  const printed = wrong.filter((q) => {
    const e = paper.key?.[String(q.n)];
    return e?.source === "printed" && !e.book && !e.keyPage && !e.bank;
  });
  // Where the key is our own two agreeing solves, that is already the AI's answer.
  for (const q of wrong) {
    const entry = paper.key?.[String(q.n)];
    if ((entry?.source === "solved" || entry?.source === "best") && entry.answer) own.set(q.n, norm(entry.answer));
  }
  for (const q of printed) {
    const stored = paper.key?.[String(q.n)]?.working;
    const label = stored ? proveWorking(q, stored).label : null;
    if (label) own.set(q.n, label);
  }
  const missing = printed.filter((q) => !own.has(q.n));
  for (let i = 0; i < missing.length; i += 8) {
    const qs = missing.slice(i, i + 8);
    try {
      const out = await askJson({
        paperId: paper.id,
        job: "solve",
        step: `own-answer-${i / 8 + 1}`,
        schema: WorkingBatchSchema,
        effort: "high",
        content: [...(await paperBlocks(paper)), { type: "text", text: solvePrompt(qs, SOLVE_A) }],
      });
      for (const working of parseWorkingBatch(out, "claude")) {
        const q = qs.find((x) => x.n === working.n);
        const label = q ? proveWorking(q, working).label : null;
        if (q && label) own.set(q.n, label);
      }
    } catch (error) {
      // If this check is declined the printed key stands on its own, as it does for a question the AI cannot answer.
      if (!(error instanceof RefusalError)) throw error;
      console.error(`[paper ${paper.id}] own-answer check declined (${error.category ?? "no category"})`);
    }
  }
  return own;
}

async function analysePaper(paper: Paper) {
  const questions = paper.questions ?? [];
  const allWrong = questions.filter((q) => {
    if (q.type !== "mcq") return false;
    const entry = paper.key?.[String(q.n)];
    const mine = norm(paper.answers[String(q.n)]);
    return Boolean(entry?.answer) && entry?.source !== "unsure" && mine !== "" && mine !== norm(entry?.answer);
  });

  // Questions where the student's own choice could also be the book's answer are set aside before grouping.
  const setAside: MistakeNote[] = [];
  const wrong: Question[] = [];
  for (const q of allWrong) {
    if (await studentChoiceAlsoRight(paper, q)) {
      setAside.push({ n: q.n, idea: "", whyTempting: "", aiAnswer: paper.key?.[String(q.n)]?.answer ?? null, disputed: true });
    } else wrong.push(q);
  }

  if (wrong.length === 0) {
    await updatePaper(paper.id, (p) => {
      p.notes = setAside;
      p.ideas = [];
      p.analysed = true;
    });
    return;
  }

  // Idea names from earlier papers, so the same weak spot carries the same name every time it comes up.
  const earlier = [...new Set((await otherPapers(paper.id)).flatMap((o) => (o.ideas ?? []).map((i) => i.name)))]
    .filter((name) => name !== "Other mistakes")
    .slice(0, 60);

  const list = wrong
    .map((q) => `Question ${q.n}: the student chose ${paper.answers[String(q.n)]}; the answer key says ${paper.key?.[String(q.n)]?.answer}.`)
    .join("\n");

  const out = await askJson({
    paperId: paper.id,
    job: "analyse",
    step: "analyse",
    schema: AnalyseSchema,
    effort: "medium",
    content: [
      ...(await paperBlocks(paper)),
      {
        type: "text",
        text: `A student took the paper above and got these questions wrong:

${list}

For each of these questions:
- n: the question number.
- why_key_right: one sentence on why the answer key's option is the right one, worked out from the question and its figure.
- also_acceptable: could the option the student chose be the answer printed in a school textbook or coaching answer key for this question, as it is worded? Judge by what books at this class level say, not by the strictest reading. true when the question is loosely worded so that the student's option can be defended as well as the key's, or when the student chose a combined option (such as "Both (1) and (2)") that includes the key's answer and whose other part is also commonly taught as true for this question. false if any part of the student's option is wrong for the question as asked. Most wrong answers are simply wrong; use true only when a teacher could fairly accept the student's option.
- idea: the one concept or skill the student needs to get this question right, as a short name of at most 6 plain words (for example "Measure angles from the normal"). It is the idea in why_key_right, the one that leads to the key's option, never the idea behind the option the student chose. Name the idea, not the topic: "Pressure grows with depth", not "Pressure".
- why_tempting: one sentence on why the option the student chose looks right. Say what it would mean if it were true. No scolding, no "you".

${earlier.length ? `Idea names already used on this student's earlier papers:\n${earlier.map((n) => `- ${n}`).join("\n")}\nIf a question went wrong for one of these same reasons, use that name, spelled exactly the same, instead of writing a new one. Write a new name only when none of them fits.\n\n` : ""}Then ideas: group the questions that went wrong for the same underlying reason, even across subjects. Use exactly the idea names you gave above. Do not force unrelated questions together; an idea with one question is fine. Every question in the list above must appear in exactly one idea.
- name: the idea name.
- explain: one plain sentence that states the correct idea, so that reading it would help with every question in the group.
- questions: the question numbers.`,
      },
    ],
  });

  const own = await ownAnswers(paper, wrong);

  const wrongSet = new Set(wrong.map((q) => q.n));
  const notes: MistakeNote[] = out.mistakes
    .filter((m) => wrongSet.has(m.n))
    .map((m) => ({
      n: m.n,
      idea: m.idea.trim(),
      whyTempting: m.why_tempting.trim(),
      aiAnswer: own.get(m.n) ?? null,
      // A printed key always decides. Only an answer we worked out ourselves can be put in doubt this way.
      ...(m.also_acceptable && ["solved", "best"].includes(paper.key?.[String(m.n)]?.source ?? "") ? { disputed: true } : {}),
    }));

  const placed = new Set<number>();
  const ideas: Idea[] = [];
  for (const idea of out.ideas) {
    const qs = idea.questions.filter((n) => wrongSet.has(n) && !placed.has(n));
    qs.forEach((n) => placed.add(n));
    if (qs.length) ideas.push({ name: idea.name.trim(), explain: idea.explain.trim(), questions: qs });
  }
  const left = wrong.map((q) => q.n).filter((n) => !placed.has(n));
  if (left.length) ideas.push({ name: "Other mistakes", explain: "These did not fit one clear idea.", questions: left });
  ideas.sort((a, b) => b.questions.length - a.questions.length);

  await updatePaper(paper.id, (p) => {
    p.notes = [...notes, ...setAside];
    p.ideas = ideas;
    p.analysed = true;
  });
}
