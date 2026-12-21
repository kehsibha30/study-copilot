"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { PaperView, QuestionView } from "@/lib/view";

export default function Results({ paper, onChange }: { paper: PaperView; onChange: (p: PaperView) => void }) {
  const [error, setError] = useState<string | null>(null);
  const s = paper.summary!;
  const byN = new Map(paper.questions.map((q) => [q.n, q]));
  const top = paper.ideas[0];
  const nextIdea = paper.ideas.find((i) => i.state === "new" || i.state === "started");
  const nextUp = nextIdea?.id;
  const of = (v: QuestionView["verdict"]) => paper.questions.filter((q) => q.verdict === v);
  const unsure = of("unsure");
  const reported = of("reported");
  const skipped = of("skipped");
  const written = of("written");
  const needsCheck = paper.questions.filter((q) => q.provenance === "needs_check" || (q.verdict === "unsure" && (q.competing?.length ?? 0) > 0));
  const everyMcq = paper.questions.filter((q) => q.type === "mcq");

  async function report(n: number, on: boolean) {
    setError(null);
    try {
      const res = await fetch(`/api/papers/${paper.id}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n, reported: on }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onChange(data.paper);
    } catch {
      setError("That did not go through. Try again.");
    }
  }

  // Questions whose answer the AI worked out itself (or could not settle), and no book answer yet.
  const checkList = paper.questions.filter(
    (q) => q.type === "mcq" && !q.fromBook && (q.keySource === "best" || q.fromBank || q.verdict === "unsure" || (q.verdict === "wrong" && q.keySource === "solved"))
  );

  const canAddKey = !paper.hasKeyPage && !paper.hasPrintedKey;

  // Late answer key: read it, then offer (never force) to regroup the mistakes, which costs money.
  const keyInput = useRef<HTMLInputElement>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMsg, setKeyMsg] = useState<string | null>(null);
  const [regrouping, setRegrouping] = useState(false);

  async function addKey(chosen: FileList | null) {
    if (!chosen || chosen.length === 0 || keyBusy) return;
    const files = Array.from(chosen).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    setKeyBusy(true);
    setKeyMsg(null);
    setError(null);
    try {
      const meta = files.map((f) => ({ name: f.name, type: f.type, size: f.size }));
      const post = (action: string) =>
        fetch(`/api/papers/${paper.id}/key-page`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, files: meta }) });
      const prep = await post("prepare");
      const ready = await prep.json();
      if (!prep.ok) throw new Error(ready.error);
      await Promise.all(
        (ready.uploads as { url: string }[]).map(async (u, i) => {
          const put = await fetch(u.url, { method: "PUT", headers: { "Content-Type": files[i].type, "x-upsert": "true" }, body: files[i] });
          if (!put.ok) throw new Error("A page did not finish uploading. Check your connection and try again.");
        })
      );
      const res = await post("apply");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setKeyMsg(data.note);
      if (data.paper) onChange(data.paper);
    } catch (e) {
      setKeyMsg(e instanceof Error && e.message ? e.message : "That did not go through. Try again.");
    } finally {
      setKeyBusy(false);
      if (keyInput.current) keyInput.current.value = "";
    }
  }

  async function regroup() {
    if (regrouping) return;
    setRegrouping(true);
    setError(null);
    try {
      const res = await fetch(`/api/papers/${paper.id}/regroup`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onChange(data.paper);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "That did not go through. Try again.");
      setRegrouping(false);
    }
  }

  async function confirmAnswer(n: number, answer: string) {
    setError(null);
    try {
      const res = await fetch(`/api/papers/${paper.id}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n, answer }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onChange(data.paper);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "That did not go through. Try again.");
    }
  }

  async function bookSays(n: number, answer: string) {
    setError(null);
    try {
      const res = await fetch(`/api/papers/${paper.id}/book`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n, answer }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onChange(data.paper);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "That did not go through. Try again.");
    }
  }

  async function leaveOut(on: boolean) {
    setError(null);
    try {
      const res = await fetch(`/api/papers/${paper.id}/exclude`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ excluded: on }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onChange(data.paper);
    } catch {
      setError("That did not go through. Try again.");
    }
  }

  let headline: string;
  if (s.wrong === 0) headline = s.counted > 0 ? "No mistakes. Every answer we could check is right." : "We could not check any answers on this paper.";
  else if (top && top.questions.length > 1 && paper.ideas.length > 1)
    headline = `${s.wrong} mistakes. ${top.questions.length} of them come from one idea.`;
  else if (top && top.questions.length > 1) headline = `${s.wrong} mistakes, all from one idea.`;
  else headline = s.wrong === 1 ? "1 mistake." : `${s.wrong} mistakes, each from a different idea.`;

  return (
    <div className="stack" style={{ gap: 22 }}>
      <div>
        <p className="muted tiny">{paper.title}</p>
        <h1>{headline}</h1>
        <p className="lede">
          You got {s.correct} of {s.counted} right
          {s.skipped > 0 && `, and skipped ${s.skipped}`}.
          {s.unsure > 0 && ` ${s.unsure} ${s.unsure === 1 ? "question needs" : "questions need"} a quick check because we could not be sure of the answer.`}
        </p>
        {paper.regroupOffer && (
          <div className="notice" style={{ marginTop: 12 }}>
            The answer key changed some answers. Group the mistakes again so the ideas match? It costs about 10 to 30 cents.
            {paper.hasPractice && " Practice he has already done on the old ideas will start again."}{" "}
            <button type="button" className="linkbtn" onClick={regroup} aria-busy={regrouping}>{regrouping ? "Starting…" : "Group them again"}</button>
          </div>
        )}
        {/* The one next step on this screen: the next thing to practise, or a new paper when nothing is left. */}
        <div className="row" style={{ marginTop: 16 }}>
          {nextIdea ? (
            <>
              <Link href={`/papers/${paper.id}/fix/${nextIdea.id}`} className="btn">
                {nextIdea.state === "started" ? "Carry on" : "Next: practise"} &ldquo;{nextIdea.name}&rdquo;
              </Link>
              <span className="muted tiny">A few short steps, then one new question.</span>
            </>
          ) : (
            <Link href="/" className="btn">Upload another paper</Link>
          )}
        </div>
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      {paper.ideas.map((idea, i) => (
        <details className="idea" key={idea.id} open={nextUp ? idea.id === nextUp : i === 0}>
          <summary>
            <div>
              <h3>{idea.name}</h3>
              <p className="muted" style={{ marginTop: 4 }}>{idea.explain}</p>
            </div>
            <span className={`pill${idea.state === "needs_more" ? " warn" : ""}`}>
              {idea.state === "solved_alone"
                ? "Solved a new one alone"
                : idea.state === "needs_more"
                  ? "Come back to this"
                  : idea.state === "walked_through"
                    ? "Walked through"
                    : `${idea.questions.length} ${idea.questions.length === 1 ? "question" : "questions"}`}
            </span>
          </summary>
          <div className="body">
            <p style={{ padding: "12px 0 4px" }}>
              {/* Quiet: the one main button is at the top of the screen. */}
              <Link href={`/papers/${paper.id}/fix/${idea.id}`} className="btn ghost">
                {idea.state === "new" ? "Practise this" : idea.state === "started" ? "Carry on" : "See how it went"}
              </Link>
            </p>
            {idea.questions.map((n) => {
              const q = byN.get(n);
              return q ? <Mistake key={n} q={q} paper={paper} onConfirm={confirmAnswer} /> : null;
            })}
          </div>
        </details>
      ))}

      <div className="card">
        <h3 style={{ marginBottom: 12 }}>Your paper at a glance</h3>
        <div className="strip">
          {paper.questions
            .filter((q) => q.type === "mcq")
            .map((q) => (
              <span key={q.n} className={`sq ${q.verdict === "correct" || q.verdict === "wrong" ? q.verdict : ""}`} title={label(q.verdict)}>
                {q.n}
              </span>
            ))}
        </div>
        <div className="legend">
          <span><i className="correct" />Right</span>
          <span><i className="wrong" />Wrong</span>
          <span><i />Skipped or not counted</span>
        </div>
      </div>

      <div>
        {needsCheck.length > 0 && (
          <div className="card">
            <h3 style={{ marginBottom: 8 }}>Needs a quick check ({needsCheck.length})</h3>
            <p className="muted" style={{ marginBottom: 12 }}>
              Two workings do not agree, so these are not counted yet. Read the short steps, pick the answer that is right, and it is saved.
            </p>
            <div className="stack">
              {needsCheck.map((q) => (
                <NeedsCheck key={q.n} q={q} paper={paper} onConfirm={confirmAnswer} />
              ))}
            </div>
          </div>
        )}
        {unsure.length > 0 && needsCheck.length === 0 && (
          <details className="quiet">
            <summary>Not counted ({unsure.length})</summary>
            <div className="inner stack">
              <p className="muted">We could not be sure of the right answer to these, so they do not count for or against you. Ask your teacher.</p>
              {unsure.map((q) => (
                <Line
                  key={q.n}
                  q={q}
                  paper={paper}
                  note={q.disputed ? `You chose ${paper.answers[String(q.n)]}. That can also be argued as right, so it is not marked wrong. Ask your teacher which answer your book takes.` : undefined}
                />
              ))}
            </div>
          </details>
        )}
        {reported.length > 0 && (
          <details className="quiet">
            <summary>You said these look wrong ({reported.length})</summary>
            <div className="inner stack">
              <p className="muted">These are left out until someone has checked them.</p>
              {reported.map((q) => (
                <div key={q.n}>
                  <Line q={q} paper={paper} />
                  <button className="linkbtn" onClick={() => report(q.n, false)}>Count it again</button>
                </div>
              ))}
            </div>
          </details>
        )}
        {skipped.length > 0 && (
          <details className="quiet">
            <summary>Skipped ({skipped.length})</summary>
            <div className="inner stack">{skipped.map((q) => <Line key={q.n} q={q} paper={paper} />)}</div>
          </details>
        )}
        {written.length > 0 && (
          <details className="quiet">
            <summary>Written questions ({written.length})</summary>
            <div className="inner stack">
              <p className="muted">Questions without options are not checked yet in this version.</p>
              {written.map((q) => <Line key={q.n} q={q} paper={paper} />)}
            </div>
          </details>
        )}
        {(checkList.length > 0 || canAddKey) && (
          <details className="quiet">
            <summary>
              {checkList.length > 0
                ? `For a parent: check ${checkList.length === 1 ? "this answer" : `these ${checkList.length} answers`} against the book`
                : "For a parent: add the answer key"}
            </summary>
            <div className="inner stack">
              {checkList.length > 0 && (
                <p className="muted">
                  These are answers the AI worked out itself, could not settle, or reused from an earlier paper. Tap the answer your book gives. The book always wins, and the question is counted from then on.
                </p>
              )}
              {(keyMsg ?? paper.keyNote) && <p className="muted">{keyMsg ?? paper.keyNote}</p>}
              {canAddKey && (
                <p className="muted">
                  Have the answer key?{" "}
                  <button type="button" className="linkbtn" onClick={() => keyInput.current?.click()} aria-busy={keyBusy}>
                    {keyBusy ? "Reading it…" : "Add a photo of it"}
                  </button>
                  <input ref={keyInput} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => addKey(e.target.files)} />
                </p>
              )}
              {checkList.map((q) => (
                <div key={q.n}>
                  <Line q={q} paper={paper} note={`${q.fromBank ? `Saved answer, from "${q.bankFrom}". ` : ""}${q.verdict === "unsure" ? q.why ?? "We could not work out the answer." : `${q.fromBank ? "Answer" : "Our answer"}: ${q.correct}.`} He chose ${paper.answers[String(q.n)] || "nothing"}.`} />
                  <div className="row" style={{ marginTop: 6, gap: 8 }}>
                    <span className="muted tiny">Book says:</span>
                    {q.options.map((o) => (
                      <button key={o.label} type="button" className="btn ghost" style={{ padding: "4px 12px" }} title={o.text} onClick={() => bookSays(q.n, o.label)}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
        <details className="quiet" open>
          <summary>Every question, with the working</summary>
          <div className="inner stack">
            <p className="muted">Open a question to see the steps, even if you got it right.</p>
            {everyMcq.map((q) => (
              <QuestionWorking key={q.n} q={q} paper={paper} onConfirm={confirmAnswer} />
            ))}
          </div>
        </details>
        <details className="quiet">
          <summary>How this was checked</summary>
          <div className="inner stack muted">
            <p>
              {paper.hasPrintedKey
                ? "Your answers were compared with the answer key printed on the paper. The working is still written out so you can check the method."
                : "This paper has no answer key, so each question was worked out with steps. Calculations are checked in code. Other answers are solved independently by two different AI families when Gemini is set up. A question that still disagrees is marked Needs a quick check."}{" "}
              A parent can check any answer against the book, and the book always wins.
            </p>
            <p>AI cost for this paper: ${paper.costUsd.toFixed(2)}</p>
          </div>
        </details>
        <details className="quiet">
          <summary>{paper.excluded ? "This paper is left out of what to work on" : "Was this a test run?"}</summary>
          <div className="inner stack muted">
            <p>
              {paper.excluded
                ? "Its mistakes do not show in what to work on."
                : "If this paper was only a try-out, leave it out so its mistakes do not show in what to work on."}
            </p>
            <div>
              <button className="linkbtn" onClick={() => leaveOut(!paper.excluded)}>
                {paper.excluded ? "Count this paper again" : "Leave this paper out"}
              </button>
            </div>
          </div>
        </details>
      </div>

      <p><Link href="/work-on">See what to work on across all your papers</Link></p>

      {nextIdea && <p><Link href="/">Upload another paper</Link></p>}
    </div>
  );
}

function label(v: QuestionView["verdict"]) {
  if (v === "correct") return "Right";
  if (v === "wrong") return "Wrong";
  if (v === "skipped") return "Skipped";
  return "Not counted";
}

function pageHref(paper: PaperView, q: QuestionView) {
  const base = `/api/papers/${paper.id}/file/${q.fileIndex}`;
  return paper.isPdf ? `${base}#page=${q.page}` : base;
}

function Meta({ q, paper }: { q: QuestionView; paper: PaperView }) {
  return (
    <span className="muted tiny">
      Question {q.n}
      {q.section && ` · ${q.section}`} ·{" "}
      <a href={pageHref(paper, q)} target="_blank" rel="noreferrer">
        {q.hasFigure ? `See the figure on page ${q.page}` : `Page ${q.page}`}
      </a>
    </span>
  );
}

function Line({ q, paper, note }: { q: QuestionView; paper: PaperView; note?: string }) {
  return (
    <div>
      <Meta q={q} paper={paper} />
      <div>{q.text}</div>
      {q.trustBadge && <span className={`badge ${q.provenance ?? ""}`}>{q.trustBadge}</span>}
      {note && <div className="muted tiny" style={{ marginTop: 4 }}>{note}</div>}
      <WorkingBlock q={q} open />
    </div>
  );
}

function WorkingBlock({ q, open }: { q: QuestionView; open?: boolean }) {
  const steps = q.working?.steps ?? [];
  if (steps.length === 0 && !q.figureDescription) return null;
  return (
    <details className="working" open={open}>
      <summary>How this was worked out</summary>
      {q.figureDescription && <p className="muted tiny">Figure: {q.figureDescription}</p>}
      {steps.length > 0 && (
        <ol className="steps">
          {steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
    </details>
  );
}

function NeedsCheck({ q, paper, onConfirm }: { q: QuestionView; paper: PaperView; onConfirm: (n: number, answer: string) => void }) {
  const sides = (q.competing && q.competing.length > 0 ? q.competing : q.working ? [q.working] : []).slice(0, 2);
  return (
    <div className="needs">
      <Meta q={q} paper={paper} />
      {q.trustBadge && <span className="badge needs_check">{q.trustBadge}</span>}
      <div className="qtext">{q.text}</div>
      <div className="sides">
        {sides.map((w, i) => (
          <div key={i} className="sidebox">
            <p className="tiny muted">Working {i + 1}{w.matchedOption ? ` · option ${w.matchedOption}` : ""}</p>
            <ol className="steps">
              {(w.steps.length > 0 ? w.steps : [w.short]).map((step, j) => (
                <li key={j}>{step}</li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      <div className="row" style={{ marginTop: 8, gap: 8 }}>
        <span className="muted tiny">This is the right answer:</span>
        {q.options.map((o) => (
          <button key={o.label} type="button" className="btn ghost" style={{ padding: "4px 12px" }} title={o.text} onClick={() => onConfirm(q.n, o.label)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function QuestionWorking({ q, paper, onConfirm }: { q: QuestionView; paper: PaperView; onConfirm: (n: number, answer: string) => void }) {
  if (q.provenance === "needs_check") return <NeedsCheck q={q} paper={paper} onConfirm={onConfirm} />;
  return (
    <details className="quiet">
      <summary>
        Question {q.n}
        {q.trustBadge ? ` · ${q.trustBadge}` : ""}
        {q.verdict === "wrong" ? " · missed" : q.verdict === "correct" ? " · right" : ""}
      </summary>
      <div className="inner">
        <Mistake q={q} paper={paper} onConfirm={onConfirm} compact />
      </div>
    </details>
  );
}

function Mistake({ q, paper, onConfirm, compact }: { q: QuestionView; paper: PaperView; onConfirm: (n: number, answer: string) => void; compact?: boolean }) {
  const mine = paper.answers[String(q.n)];
  return (
    <div className={compact ? "" : "mistake"}>
      {!compact && <Meta q={q} paper={paper} />}
      {q.trustBadge && <span className={`badge ${q.provenance ?? ""}`}>{q.trustBadge}</span>}
      <div className="qtext">{q.text}</div>
      {q.options.map((o) => {
        const isMine = o.label === mine;
        const isRight = o.label === q.correct;
        return (
          <div key={o.label} className={`choice${isMine ? " mine" : ""}${isRight ? " right" : ""}`}>
            <span>{o.label}.</span>
            <span>{o.text}</span>
            {isMine && <span className="tag">You chose this</span>}
            {isRight && <span className="tag">Right answer</span>}
          </div>
        );
      })}
      {q.whyTempting && <p className="why">Why {mine} looks right: {q.whyTempting}</p>}
      <WorkingBlock q={q} open={q.verdict === "wrong" || !compact} />
      {q.provenance === "needs_check" && <NeedsCheck q={q} paper={paper} onConfirm={onConfirm} />}
    </div>
  );
}
