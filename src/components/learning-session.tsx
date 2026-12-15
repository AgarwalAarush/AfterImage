"use client";
import { PracticeSources } from "./practice-sources";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, CheckCircle2, Clock, Code, Layers, MessagesSquare, Pencil, RotateCcw, Search, Send, Sparkles, X } from "lucide-react";
import type { Concept, LearningData, LearningMode, LearningSession, LearningAction } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { paperDisplayTitle } from "./paper-card-copy";
import type { Conversation, Proposal, Run } from "./learning-ai";
import { useConversation } from "./learning-ai";
import { cadenceDue, depthLabel, lastCompleted, lastCovered, longDate, MODES, Pill, Prose, shortDate, Spinner, titleOf, whenLabel } from "./learning-common";
import { DictationField } from "./learning-dictation";
import styles from "./learning.module.css";

export type ResumeRequest = { session: LearningSession; nonce: number };

/* ---------- Transcript ---------- */
export function Transcript({ session, run, mode, onRetry, onRecheck, follow = true }: {
  session: LearningSession; run: Run | null; mode: LearningMode; onRetry: () => void; onRecheck: () => void; follow?: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  const marker = `${session.id}:${session.turns.length}:${run?.id ?? ""}`;
  useEffect(() => { if (follow && (marker.split(":")[1] !== "0" || run)) end.current?.scrollIntoView({ block: "nearest" }); }, [marker, run, follow]);
  return <div className={styles.transcript} aria-live="polite">
    {session.turns.map((turn, index) => <div key={index} className={styles.exchange}>
      {turn.input && (mode === "recall" && index === 0
        ? <details className={styles.explanation}><summary>Your explanation</summary><Prose text={turn.input} compact /></details>
        : <div className={styles.userTurn}><span className={styles.turnLabel}>You</span><p>{turn.input}</p></div>)}
      <div className={styles.tutorTurn}><span className={styles.turnLabel}>Tutor</span><Prose text={turn.answer} /><PracticeSources answer={turn.answer} /></div>
    </div>)}
    {run && <div className={styles.exchange}>
      {run.input && (mode === "recall" && session.turns.length === 0
        ? <details className={styles.explanation}><summary>Your explanation</summary><Prose text={run.input} compact /></details>
        : <div className={styles.userTurn}><span className={styles.turnLabel}>You</span><p>{run.input}</p></div>)}
      {run.phase === "failed" || run.phase === "stalled"
        ? <div className={styles.notice} role="alert" data-kind="error">
            <div><strong>{run.phase === "stalled" ? "Lost track of the tutor." : "That didn't go through."}</strong>
              <p>{run.error}{run.retry === "same" && " Retrying is safe; it won't create a duplicate."}</p></div>
            <button className="button small" onClick={run.phase === "stalled" ? onRecheck : onRetry}><RotateCcw size={14} /> {run.phase === "stalled" ? "Check again" : "Try again"}</button>
          </div>
        : <div className={styles.tutorTurn}><span className={styles.turnLabel}>Tutor</span>
            {run.answer ? <><Prose text={run.answer} /><span className="stream-cursor" aria-label="Writing" /></>
              : <Spinner label={run.phase === "sending" ? "Sending…" : run.status === "running" ? "Reading the paper and thinking…" : "Waiting for the tutor…"} />}
          </div>}
    </div>}
    <div ref={end} />
  </div>;
}

/* ---------- Composer ---------- */
export function Composer({ value, onChange, onSend, busy, disabled, placeholder, chips, label }: {
  value: string; onChange: (value: string) => void; onSend: () => void; busy: boolean; disabled?: boolean;
  placeholder: string; chips?: string[]; label?: string;
}) {
  const ready = !busy && !disabled && value.trim().length > 0;
  return <div className={styles.composer}>
    {chips && chips.length > 0 && <div className={styles.chips} aria-label="Quick replies">
      {chips.map(chip => <button key={chip} type="button" className={styles.chip} onClick={() => onChange(chip)} disabled={busy || disabled}>{chip}</button>)}
    </div>}
    <DictationField value={value} onChange={onChange} label={label} placeholder={placeholder} rows={4} maxLength={10000} onSubmit={() => ready && onSend()} />
    <div className={styles.composerActions}>
      <span className={styles.hint}>⌘↵ to send</span>
      <button className="button primary" onClick={onSend} disabled={!ready}><Send size={14} /> Send</button>
    </div>
  </div>;
}

/* ---------- Suggested cards ---------- */
export function ProposalList({ proposals, papers, concepts, added, onEdit, onDismiss, onAccept }: {
  proposals: Proposal[]; papers: Map<string, Paper>; concepts: Concept[]; added: number;
  onEdit: Conversation["edit"]; onDismiss: Conversation["dismiss"]; onAccept: Conversation["accept"];
}) {
  if (!proposals.length && !added) return null;
  return <section className={styles.proposals} aria-label="Suggested flashcards">
    <header>
      <div><h3>{proposals.length ? `${proposals.length} suggested card${proposals.length === 1 ? "" : "s"}` : "Cards added"}</h3>
        <p>{proposals.length ? "Written from this paper's source passages. Edit anything that isn't how you'd say it, then keep the ones worth reviewing." : ""}
          {added > 0 && <span className={styles.added}><CheckCircle2 size={14} /> {added} card{added === 1 ? "" : "s"} added. They first come due tomorrow.</span>}</p></div>
      {proposals.length > 1 && <button className="button small" onClick={() => void onAccept(proposals.map(p => p.id))} disabled={proposals.some(p => p.state === "saving")}><Check size={14} /> Add all</button>}
    </header>
    {proposals.map(proposal => <ProposalCard key={proposal.id} proposal={proposal} paper={titleOf(papers, proposal.paperId)} concepts={concepts.filter(c => c.paperIds.includes(proposal.paperId))} onEdit={onEdit} onDismiss={onDismiss} onAccept={onAccept} />)}
  </section>;
}
function ProposalCard({ proposal, paper, concepts, onEdit, onDismiss, onAccept }: {
  proposal: Proposal; paper: string; concepts: Concept[]; onEdit: Conversation["edit"]; onDismiss: Conversation["dismiss"]; onAccept: Conversation["accept"];
}) {
  const [editing, setEditing] = useState(false);
  const saving = proposal.state === "saving";
  const valid = proposal.question.trim().length > 0 && proposal.answer.trim().length > 0;
  return <article className={styles.proposal} data-saving={saving || undefined}>
    <div className={styles.proposalMeta}><span>{paper}</span><span>Flashcard</span></div>
    {editing ? <>
      <label className={styles.fieldLabel}>Question<textarea rows={2} maxLength={500} value={proposal.question} onChange={e => onEdit(proposal.id, { question: e.target.value })} className={styles.input} /></label>
      <label className={styles.fieldLabel}>Answer<textarea rows={4} maxLength={2400} value={proposal.answer} onChange={e => onEdit(proposal.id, { answer: e.target.value })} className={styles.input} /></label>
    </> : <><p className={styles.proposalQuestion}>{proposal.question}</p><p className={styles.proposalAnswer}>{proposal.answer}</p></>}
    {concepts.length > 0 && <div className={styles.chips} role="group" aria-label="Link to concepts">
      <span className={styles.hint}>Link to</span>
      {concepts.map(c => { const on = proposal.conceptIds.includes(c.id); return <button key={c.id} type="button" aria-pressed={on} disabled={saving} className={styles.chip}
        onClick={() => onEdit(proposal.id, { conceptIds: on ? proposal.conceptIds.filter(id => id !== c.id) : [...proposal.conceptIds, c.id] })}>{on && <Check size={11} />} {c.name}</button>; })}
    </div>}
    {proposal.error && <p className={styles.fieldNote} role="alert">{proposal.error}</p>}
    <div className={styles.rowActions}>
      <button className="button small primary" disabled={saving || !valid} onClick={() => void onAccept([proposal.id])}><Check size={14} /> {saving ? "Adding…" : "Add card"}</button>
      <button className="button small" onClick={() => setEditing(value => !value)} disabled={saving}>{editing ? <><Check size={14} /> Done</> : <><Pencil size={14} /> Edit</>}</button>
      <button className="text-button" onClick={() => onDismiss(proposal.id)} disabled={saving}>Skip</button>
    </div>
  </article>;
}

/* ---------- Paper picker ---------- */
const PICK_LIMIT: Record<LearningMode, number> = { recall: 1, interview: 4, synthesis: 12, implementation: 3 };
function suggestPapers(papers: Paper[], data: LearningData, count: number) {
  const covered = lastCovered(data.sessions);
  const rank = { master: 0, understand: 1, reference: 2 };
  const studied = papers.filter(p => (data.depths[p.id] ?? "reference") !== "reference");
  return [...(studied.length ? studied : papers)]
    .sort((a, b) => (covered.get(a.id) ?? "").localeCompare(covered.get(b.id) ?? "") || rank[data.depths[a.id] ?? "reference"] - rank[data.depths[b.id] ?? "reference"] || a.title.localeCompare(b.title))
    .slice(0, count).map(p => p.id);
}
function PaperPicker({ papers, data, selected, max, onChange }: { papers: Paper[]; data: LearningData; selected: string[]; max: number; onChange: (ids: string[]) => void }) {
  const [query, setQuery] = useState("");
  const covered = useMemo(() => lastCovered(data.sessions), [data.sessions]);
  const needle = query.trim().toLowerCase();
  const shown = papers.filter(p => !needle || `${p.title} ${p.authors} ${p.topics.join(" ")}`.toLowerCase().includes(needle));
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter(x => x !== id) : selected.length < max ? [...selected, id] : selected);
  return <div className={styles.picker}>
    <div className={styles.pickerBar}>
      <label className={styles.search}><Search size={15} aria-hidden="true" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search your library" aria-label="Search papers" /></label>
      <span className={styles.hint}>{selected.length} of {max} selected</span>
      <button className="text-button" onClick={() => onChange(suggestPapers(papers, data, Math.min(max, 3)))}><Sparkles size={13} /> Suggest</button>
    </div>
    <ul className={styles.pickerList} role="group" aria-label="Papers">
      {shown.map(paper => {
        const on = selected.includes(paper.id), full = !on && selected.length >= max, depth = data.depths[paper.id] ?? "reference", when = covered.get(paper.id);
        return <li key={paper.id}><button type="button" role="checkbox" aria-checked={on} disabled={full} className={styles.pickRow} data-on={on || undefined} onClick={() => toggle(paper.id)}>
          <span className={styles.check} aria-hidden="true">{on && <Check size={12} />}</span>
          <span className={styles.pickText}><strong>{paperDisplayTitle(paper.title)}</strong><small>{paper.authors} · {paper.year}{when ? ` · practised ${shortDate(when)}` : " · not practised yet"}</small></span>
          <Pill kind={depth === "master" ? "accent" : "neutral"}>{depthLabel(depth)}</Pill>
        </button></li>;
      })}
      {!shown.length && <li className={styles.pickerEmpty}>{papers.length ? "No papers match." : "Save papers to your library first."}</li>}
    </ul>
  </div>;
}

/* ---------- Practice ---------- */
const MODE_ICON: Record<Exclude<LearningMode, "recall">, ReactNode> = { interview: <MessagesSquare size={18} />, synthesis: <Layers size={18} />, implementation: <Code size={18} /> };
const FOCUS_COPY: Record<Exclude<LearningMode, "recall">, { label: string; placeholder: string }> = {
  interview: { label: "Focus (optional)", placeholder: "e.g. the derivation, scaling behaviour, or where the claim might not hold" },
  synthesis: { label: "Theme or question to synthesize around", placeholder: "e.g. how do these methods trade memory for quality?" },
  implementation: { label: "What should the exercise build? (optional)", placeholder: "e.g. the core update rule on a toy problem" },
};
const QUICK: Record<Exclude<LearningMode, "recall">, string[]> = {
  interview: ["I'm not sure. Give me a hint.", "Let me restate that more carefully.", "Make the next question harder."],
  synthesis: ["Where do these papers actually disagree?", "What would a decisive experiment look like?", "Summarize where I should go next."],
  implementation: ["Give me a hint without the answer.", "Show a small test I can check by hand.", "Here's my approach. Please review it."],
};

export function PracticePanel({ papers, data, save, resume, onOpenPaper }: {
  papers: Paper[]; data: LearningData; save: (action: LearningAction) => Promise<boolean>; resume: ResumeRequest | null; onOpenPaper: (id: string) => void;
}) {
  const conversation = useConversation({ data, save });
  const { session, run } = conversation;
  const [view, setView] = useState<"home" | "setup" | "run">("home");
  const [mode, setMode] = useState<Exclude<LearningMode, "recall">>("interview");
  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState("");
  const [reply, setReply] = useState("");
  const [finishError, setFinishError] = useState(false);
  const paperMap = useMemo(() => new Map(papers.map(p => [p.id, p])), [papers]);
  const handled = useRef(0);

  useEffect(() => {
    if (!resume || resume.nonce === handled.current || resume.session.mode === "recall") return;
    handled.current = resume.nonce;
    conversation.begin(resume.session);
    setReply("");
    setView("run");
  }, [resume, conversation]);

  const openSetup = (next: Exclude<LearningMode, "recall">) => {
    setMode(next); setFocus(""); setSelected(suggestPapers(papers, data, next === "synthesis" ? 4 : next === "interview" ? 2 : 1)); setView("setup");
  };
  const min = mode === "synthesis" ? 2 : 1;
  const start = () => {
    conversation.begin({ id: crypto.randomUUID(), mode, paperIds: selected, turns: [], updatedAt: new Date().toISOString() }, { focus });
    setReply(""); setView("run");
    conversation.send("");
  };
  const submit = () => { if (!reply.trim()) return; conversation.send(reply); setReply(""); };
  const finish = async () => setFinishError(!(await conversation.complete()));
  const busy = Boolean(run && run.phase !== "failed");
  const done = Boolean(session?.completedAt);

  if (view === "run" && session) {
    const m = session.mode as Exclude<LearningMode, "recall">;
    return <div className={styles.stack}>
      <header className={styles.runHeader}>
        <div>
          <button className="text-button" onClick={() => { setView("home"); }}><ArrowLeft size={14} /> Practice</button>
          <h2>{MODES[m].label}</h2>
          <div className={styles.paperChips}>{session.paperIds.map(id => <button key={id} className={styles.paperChip} onClick={() => onOpenPaper(id)} title="Open paper">{titleOf(paperMap, id)}</button>)}</div>
        </div>
        <div className={styles.rowActions}>
          <span className={styles.hint}>{session.turns.length} exchange{session.turns.length === 1 ? "" : "s"} · aim for ~{MODES[m].minutes} min</span>
          {!done && <button className="button" disabled={!session.turns.length || busy} onClick={() => void finish()}><CheckCircle2 size={14} /> Finish session</button>}
        </div>
      </header>
      {conversation.saveError && <div className={styles.notice} role="alert" data-kind="error"><p>{conversation.saveError}</p><button className="button small" onClick={conversation.retrySave}>Save again</button></div>}
      {finishError && <div className={styles.notice} role="alert" data-kind="error"><p>Couldn&apos;t mark the session finished. Try again.</p></div>}
      <Transcript session={session} run={run} mode={m} onRetry={conversation.retry} onRecheck={conversation.recheck} />
      {done ? <div className={styles.notice} data-kind="done"><p><CheckCircle2 size={15} /> Finished {longDate(session.completedAt!)}. It&apos;s saved in History.</p><button className="button small" onClick={() => setView("home")}>Back to Practice</button></div>
        : !session.turns.length && !run ? <div className={styles.notice} data-kind="info"><p>The tutor hasn&apos;t started yet.</p><button className="button small primary" onClick={() => conversation.send("")}>Start</button></div>
        : <Composer value={reply} onChange={setReply} onSend={submit} busy={busy} chips={QUICK[m]} placeholder="Answer in your own words. Reasoning out loud is welcome." />}
    </div>;
  }

  if (view === "setup") {
    const copy = FOCUS_COPY[mode];
    return <div className={styles.stack}>
      <header className={styles.runHeader}><div>
        <button className="text-button" onClick={() => setView("home")}><ArrowLeft size={14} /> Practice</button>
        <h2>{MODES[mode].label}</h2><p className={styles.lede}>{MODES[mode].blurb}</p></div></header>
      <div className={styles.setupGrid}>
        <section className={styles.card}>
          <h3>Choose papers</h3>
          <p className={styles.muted}>{mode === "synthesis" ? "Pick at least two. The tutor reads each one's source passages." : "The tutor reads these papers' source passages and quizzes you on them."} Suggestions favour what you practised least recently.</p>
          <PaperPicker papers={papers} data={data} selected={selected} max={PICK_LIMIT[mode]} onChange={setSelected} />
        </section>
        <aside className={styles.card}>
          <h3>Session</h3>
          <p className={styles.hint}>The tutor can revisit recent chat questions and difficult cards from your selected papers.</p>
          <label className={styles.fieldLabel} htmlFor="practice-focus">{copy.label}</label>
          <textarea id="practice-focus" className={styles.input} rows={4} maxLength={1000} value={focus} onChange={e => setFocus(e.target.value)} placeholder={copy.placeholder} />
          <p className={styles.muted}><Clock size={13} /> About {MODES[mode].minutes} minutes. Your history is saved after every exchange, so you can leave and resume.</p>
          <button className="button primary full" disabled={selected.length < min || !papers.length} onClick={start}>Start {MODES[mode].label.toLowerCase()}</button>
          {selected.length < min && <p className={styles.hint}>Select {min === 2 ? "at least two papers" : "a paper"} to begin.</p>}
        </aside>
      </div>
    </div>;
  }

  const open = data.sessions.filter(s => s.mode !== "recall" && s.turns.length && !s.completedAt);
  return <div className={styles.stack}>
    <header className={styles.sectionHeader}><div><h2>Practice</h2><p className={styles.lede}>Longer, conversational sessions that go deeper than flashcards.</p></div></header>
    <div className={styles.modeGrid}>
      {(Object.keys(MODE_ICON) as (keyof typeof MODE_ICON)[]).map(key => {
        const due = cadenceDue(data.sessions, key), last = lastCompleted(data.sessions, key);
        return <article key={key} className={styles.modeCard}>
          <div className={styles.modeIcon}>{MODE_ICON[key]}</div>
          <div className={styles.modeHead}><h3>{MODES[key].label}</h3><span>{MODES[key].cadence} · ~{MODES[key].minutes} min</span></div>
          <p>{MODES[key].blurb}</p>
          <div className={styles.modeFoot}>
            <span className={styles.hint}>{last ? `Last finished ${whenLabel(last).toLowerCase()}` : "Not done yet"}</span>
            {due !== null && <Pill kind={due <= 0 ? "mid" : "neutral"}>{due <= 0 ? "Due now" : `Due in ${due} day${due === 1 ? "" : "s"}`}</Pill>}
          </div>
          <button className={`button${due !== null && due <= 0 ? " primary" : ""}`} disabled={!papers.length} onClick={() => openSetup(key)}>Set up session</button>
        </article>;
      })}
    </div>
    {open.length > 0 && <section className={styles.card}>
      <h3>In progress</h3>
      <ul className={styles.list}>{open.map(s => <li key={s.id} className={styles.listRow}>
        <div><strong>{MODES[s.mode].label}</strong><small>{s.paperIds.map(id => titleOf(paperMap, id)).join(" · ")} · {s.turns.length} exchange{s.turns.length === 1 ? "" : "s"} · {longDate(s.updatedAt)}</small></div>
        <button className="button small" onClick={() => { conversation.begin(s); setReply(""); setView("run"); }}>Resume</button>
      </li>)}</ul>
    </section>}
  </div>;
}
