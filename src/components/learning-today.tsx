"use client";
import type { PracticeSetup } from "@/lib/practice-selection";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, CheckCircle2, ChevronRight, Clock, ExternalLink, RotateCcw, Trash2 } from "lucide-react";
import { dueCards, retention, type Grade, type LearningAction, type LearningCard, type LearningData } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { cadenceDue, dueLabel, MODES, meanRetention, Pill, Prose, RetentionPill, titleOf, whenLabel } from "./learning-common";
import styles from "./learning.module.css";

export type LearningTab = "today" | "papers" | "practice" | "concepts" | "history";
const SESSION_LIMIT = 20; // About 45 seconds a card, a 15 minute daily session.
const GRADES: { key: Grade; label: string; hint: string }[] = [
  { key: "again", label: "Again", hint: "Didn't recall" },
  { key: "hard", label: "Hard", hint: "Recalled with effort" },
  { key: "good", label: "Good", hint: "Recalled" },
  { key: "easy", label: "Easy", hint: "Instant" },
];
type Tally = Record<Grade, number>;
type Run = { queue: string[]; index: number; revealed: boolean; tally: Tally; };
const emptyTally = (): Tally => ({ again: 0, hard: 0, good: 0, easy: 0 });

export function TodayPanel({ onPrepare, active, data, papers, save, onReload, onOpenPaper, onOpenConcept, onNavigate }: {
  onPrepare: (options: PracticeSetup) => void; active: boolean; data: LearningData; papers: Paper[]; save: (action: LearningAction) => Promise<boolean>; onReload: () => void;
  onOpenPaper: (id: string) => void; onOpenConcept: (id: string) => void; onNavigate: (tab: LearningTab) => void;
}) {
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const paperMap = useMemo(() => new Map(papers.map(p => [p.id, p])), [papers]);
  const due = dueCards(data);
  const queued = run && run.index < run.queue.length ? run.queue[run.index] : undefined;
  const card = queued ? due.find(c => c.id === queued) : undefined;

  useEffect(() => {
    // Keep the reviewed prefix for the tally. A refresh can remove cards
    // or schedule them in another tab. Let an in-flight grade advance first.
    if (!run || busy) return;
    const dueIds = new Set(dueCards(data).map(c => c.id));
    const queue = run.queue.filter((id, i) => i < run.index || dueIds.has(id));
    if (queue.length === run.queue.length) return;
    const advanced = queue[run.index] !== queued;
    if (advanced) setError("");
    setRun(current => current === run ? { ...run, queue, revealed: !advanced && run.revealed } : current);
  }, [run, busy, data, queued]);

  const start = useCallback(() => {
    const queue = dueCards(data).slice(0, SESSION_LIMIT).map(c => c.id);
    setError(""); setRun({ queue, index: 0, revealed: false, tally: emptyTally() });
  }, [data]);
  const reveal = useCallback(() => setRun(r => r && !r.revealed ? { ...r, revealed: true } : r), []);
  const grade = useCallback(async (g: Grade) => {
    if (!run || !run.revealed || busy || !queued) return;
    setBusy(true); setError("");
    const ok = await save({ type: "grade", id: queued, grade: g });
    setBusy(false);
    if (!ok) return setError("Couldn't confirm that grade was saved. Reload before grading it again.");
    setRun(r => {
      if (r !== run) return r;
      // The server schedules a lapse ten minutes out. Re-adding it to
      // this queue immediately would offer a grade before it is due.
      return { ...r, index: r.index + 1, revealed: false, tally: { ...r.tally, [g]: r.tally[g] + 1 } };
    });
  }, [run, busy, queued, save]);
  const remove = async () => {
    if (!queued || !window.confirm("Delete this flashcard? It won't come back.")) return;
    setBusy(true);
    const ok = await save({ type: "deleteCard", id: queued });
    setBusy(false);
    if (!ok) return setError("Couldn't delete that card.");
    setRun(r => r === run && r ? { ...r, queue: r.queue.filter((id, i) => i < r.index || id !== queued), revealed: false } : r);
  };

  useEffect(() => {
    if (!active || (run ? !card : !due.length)) return;
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.repeat || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || target?.closest("input, textarea, select, [contenteditable='true']")) return;
      const onButton = Boolean(target?.closest("button, a"));
      if (!run) {
        if (event.key === " " && !onButton) { event.preventDefault(); start(); }
        return;
      }
      if ((event.key === " " || event.key === "Enter") && !onButton) { event.preventDefault(); reveal(); }
      else if (/^[1-4]$/.test(event.key) && run.revealed) { event.preventDefault(); void grade(GRADES[Number(event.key) - 1].key); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [active, run, card, due.length, start, reveal, grade]);

  if (run && card) return <ReviewCard card={card} run={run} busy={busy} error={error} papers={paperMap} data={data}
    onReveal={reveal} onGrade={g => void grade(g)} onRemove={() => void remove()} onReload={onReload} onLeave={() => setRun(null)} onOpenPaper={onOpenPaper} onOpenConcept={onOpenConcept} />;
  if (run) return <Summary run={run} remaining={due.length} onContinue={start} onLeave={() => setRun(null)} onNavigate={onNavigate} />;

  const estimate = Math.max(1, Math.round(Math.min(due.length, SESSION_LIMIT) * 0.75));
  const next = data.cards.filter(c => Date.parse(c.dueAt) > Date.now()).map(c => c.dueAt).sort()[0];
  const byPaper = [...due.reduce((m, c) => m.set(c.paperId, (m.get(c.paperId) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const interviewDue = cadenceDue(data.sessions, "interview"), synthesisDue = cadenceDue(data.sessions, "synthesis");
  const unexplained = papers.filter(p => (data.depths[p.id] ?? "reference") !== "reference" && !data.sessions.some(s => s.mode === "recall" && s.turns.length && s.paperIds[0] === p.id)).length;
  const average = meanRetention(data.cards);

  return <div className={styles.todayGrid}>
    <section className={`${styles.card} ${styles.hero}`}>
      {!data.cards.length ? <>
        <p className={styles.eyebrowText}>Today</p>
        <h2>Your first cards come from explaining a paper.</h2>
        <p className={styles.lede}>Pick a paper you want to truly know, set its depth to Understand or Master, and explain it back from memory. The tutor critiques it and suggests cards that start tomorrow.</p>
        <div className={styles.rowActions}><button className="button primary" onClick={() => onNavigate("papers")}>Choose a paper <ArrowRight size={14} /></button></div>
      </> : due.length ? <>
        <p className={styles.eyebrowText}>Today</p>
        <div className={styles.bigNumber}><strong>{due.length}</strong><span>card{due.length === 1 ? "" : "s"} due</span></div>
        <p className={styles.lede}><Clock size={14} /> About {estimate} minute{estimate === 1 ? "" : "s"}.{due.length > SESSION_LIMIT && ` Today's session takes the ${SESSION_LIMIT} most overdue; ${due.length - SESSION_LIMIT} more can wait.`}</p>
        {byPaper.length > 0 && <ul className={styles.dueList}>{byPaper.map(([id, n]) => <li key={id}><span>{titleOf(paperMap, id)}</span><b>{n}</b></li>)}</ul>}
        <div className={styles.rowActions}><button className="button primary" onClick={start}>Start review <kbd>Space</kbd></button></div>
      </> : <>
        <p className={styles.eyebrowText}>Today</p>
        <h2><CheckCircle2 size={22} /> You&apos;re caught up.</h2>
        <p className={styles.lede}>{next ? `Your next card is due ${whenLabel(next).toLowerCase()} at ${new Date(next).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})}.` : "Nothing is scheduled."} A longer practice session is a good use of spare time.</p>
        <div className={styles.rowActions}><button className="button" onClick={() => onNavigate("practice")}>View sessions</button><button className="button" onClick={() => onNavigate("papers")}>Explain a paper</button></div>
      </>}
    </section>
    <aside className={styles.stack}>
      <section className={styles.card}>
        <h3>Review schedule</h3>
        <ul className={styles.cadence}>
          <CadenceRow label="Technical interview" detail={MODES.interview.cadence} due={interviewDue} onClick={() => onPrepare({mode:"interview"})} />
          <CadenceRow label="Monthly synthesis" detail={MODES.synthesis.cadence} due={synthesisDue} onClick={() => onPrepare({mode:"synthesis"})} />
          {unexplained > 0 && <li><button onClick={() => onNavigate("papers")}><span><b>{unexplained}</b> paper{unexplained === 1 ? "" : "s"} not explained back yet</span><ArrowRight size={14} /></button></li>}
        </ul>
      </section>
      <section className={styles.card}>
        <h3>Memory</h3>
        <dl className={styles.stats}>
          <div><dt>Cards</dt><dd>{data.cards.length}</dd></div>
          <div><dt>Concepts</dt><dd>{data.concepts.length}</dd></div>
          <div><dt>Retention</dt><dd>{average === null ? "—" : `${Math.round(average * 100)}%`}</dd></div>
        </dl>
        <p className={styles.hint}>Retention is a scheduling estimate from how long ago you reviewed each card, not a measurement.</p>
      </section>
    </aside>
  </div>;
}

function CadenceRow({ label, detail, due, onClick }: { label: string; detail: string; due: number | null; onClick: () => void }) {
  return <li><button onClick={onClick}><span><b>{label}</b><small>{detail}</small></span>
    <span className={styles.cadenceAction}>{due !== null && <Pill kind={due <= 0 ? "mid" : "neutral"}>{due <= 0 ? "Due" : `${due}d`}</Pill>}<ChevronRight aria-hidden="true" size={16} /></span></button></li>;
}

function ReviewCard({ card, run, busy, error, papers, data, onReveal, onGrade, onRemove, onReload, onLeave, onOpenPaper, onOpenConcept }: {
  card: LearningCard; run: Run; busy: boolean; error: string; papers: Map<string, Paper>; data: LearningData;
  onReveal: () => void; onGrade: (grade: Grade) => void; onRemove: () => void; onReload: () => void; onLeave: () => void;
  onOpenPaper: (id: string) => void; onOpenConcept: (id: string) => void;
}) {
  const source = papers.get(card.paperId)?.sources.find(s => s.id === card.sourceId);
  const concepts = data.concepts.filter(c => card.conceptIds.includes(c.id));
  const done = run.index, total = run.queue.length;
  return <div className={styles.reviewWrap}>
    <div className={styles.reviewTop}>
      <button className="text-button" disabled={busy} onClick={onLeave}>End session</button>
      <div className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Session progress"><span style={{ width: `${(done / total) * 100}%` }} /></div>
      <span className={styles.hint}>{done + 1} / {total}</span>
    </div>
    <article className={styles.flash}>
      <div className={styles.flashMeta}>
        <button className={styles.paperChip} onClick={() => onOpenPaper(card.paperId)} title="Open paper">{titleOf(papers, card.paperId)} <ExternalLink size={11} /></button>
        {concepts.map(c => <button key={c.id} className={styles.conceptChip} onClick={() => onOpenConcept(c.id)}>{c.name}</button>)}
        <span className={styles.spacer} />
        <RetentionPill value={card.lastReviewedAt ? retention(card) : null} />
      </div>
      <div className={styles.flashQuestion}><Prose text={card.question} /></div>
      {run.revealed
        ? <div className={styles.flashAnswer}><span className={styles.eyebrowText}>Answer</span><Prose text={card.answer} />
          {source?.url.startsWith("https://arxiv.org/") && <a className="text-button" href={source.url} target="_blank" rel="noreferrer">Revisit {source.label} ↗</a>}</div>
        : <button className={`button primary ${styles.revealButton}`} onClick={onReveal}>Show answer <kbd>Space</kbd></button>}
    </article>
    {run.revealed && <div className={styles.grades} role="group" aria-label="How well did you recall it?">
      {GRADES.map((g, i) => <button key={g.key} className={`${styles.grade} ${styles[`grade_${g.key}`]}`} disabled={busy} onClick={() => onGrade(g.key)}>
        <kbd>{i + 1}</kbd><strong>{g.label}</strong><small>{g.hint}</small>
      </button>)}
    </div>}
    {error && <div className={styles.notice} role="alert" data-kind="error"><p>{error}</p><button className="button small" onClick={onReload}><RotateCcw size={13} /> Reload</button></div>}
    <div className={styles.reviewFoot}>
      <span className={styles.hint}>{dueLabel(card)}</span>
      <button className="text-button" onClick={onRemove} disabled={busy}><Trash2 size={13} /> Delete card</button>
    </div>
  </div>;
}

function Summary({ run, remaining, onContinue, onLeave, onNavigate }: { run: Run; remaining: number; onContinue: () => void; onLeave: () => void; onNavigate: (tab: LearningTab) => void }) {
  const answered = Object.values(run.tally).reduce((a, b) => a + b, 0);
  const recalled = run.tally.good + run.tally.easy;
  return <section className={`${styles.card} ${styles.summary}`}>
    <p className={styles.eyebrowText}>Session complete</p>
    <h2><CheckCircle2 size={22} /> {answered ? `${answered} card${answered === 1 ? "" : "s"} reviewed` : "Nothing left to review"}</h2>
    {answered > 0 && <>
      <p className={styles.lede}>You recalled {recalled} of {answered} cleanly{run.tally.again ? `, and ${run.tally.again} will come back in ten minutes` : ""}.</p>
      <div className={styles.tally}>{GRADES.map(g => <div key={g.key}><strong>{run.tally[g.key]}</strong><span>{g.label}</span></div>)}</div>
    </>}
    <div className={styles.rowActions}>
      {remaining > 0 && <button className="button primary" onClick={onContinue}>Review {Math.min(remaining, SESSION_LIMIT)} more</button>}
      <button className="button" onClick={() => onNavigate("practice")}>View sessions</button>
      <button className="text-button" onClick={onLeave}>Done</button>
    </div>
  </section>;
}
