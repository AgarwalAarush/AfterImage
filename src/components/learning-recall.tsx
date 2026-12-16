"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ExternalLink, RotateCcw, Sparkles } from "lucide-react";
import type { Depth, LearningAction, LearningData, LearningSession } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { paperDisplayTitle } from "./paper-card-copy";
import { useConversation } from "./learning-ai";
import { DEPTHS, longDate, Pill, RECALL_PROMPTS, shortDate } from "./learning-common";
import { DictationField } from "./learning-dictation";
import { Composer, ProposalList, Transcript, type ResumeRequest } from "./learning-session";
import styles from "./learning.module.css";
import type { SessionStore } from "./use-learning";

const PER_ANSWER = 1150;
const draftKey = (paperId: string) => `afterimage:learning:recall:${paperId}`;
function readDraft(paperId: string) {
  try {
    const parsed = JSON.parse(localStorage.getItem(draftKey(paperId)) || "null");
    if (Array.isArray(parsed)) return RECALL_PROMPTS.map((_, i) => typeof parsed[i] === "string" ? parsed[i].slice(0, PER_ANSWER) : "");
  } catch { /* Drafts are a convenience only. */ }
  return RECALL_PROMPTS.map(() => "");
}
function writeDraft(paperId: string, answers: string[]) {
  try { if (answers.some(a => a.trim())) localStorage.setItem(draftKey(paperId), JSON.stringify(answers)); else localStorage.removeItem(draftKey(paperId)); } catch { /* Ignore blocked storage. */ }
}

export function DepthControl({ value, onChange, disabled, label }: { value: Depth; onChange: (depth: Depth) => void; disabled?: boolean; label: string }) {
  return <div className={styles.segmented} role="radiogroup" aria-label={label}>
    {DEPTHS.map(depth => <button key={depth.value} type="button" role="radio" aria-checked={value === depth.value} title={depth.hint} disabled={disabled}
      onClick={() => value !== depth.value && onChange(depth.value)}>{depth.label}</button>)}
  </div>;
}

const FOLLOW_UPS = ["Quiz me on what I missed.", "Explain the mechanism more simply.", "Which math should I be able to reproduce?"];

export function RecallView({ fromReader, paper, data, save, refresh, saveSession, resume, onBack, onOpenPaper }: {
  fromReader: boolean; paper: Paper; data: LearningData; save: (action: LearningAction) => Promise<boolean>; resume: ResumeRequest | null;
  onBack: () => void; onOpenPaper: (id: string) => void;
} & SessionStore) {
  const conversation = useConversation({ data, save, refresh, saveSession });
  const { session, run } = conversation;
  const [view, setView] = useState<"write" | "review">("write");
  const [answers, setAnswers] = useState(() => readDraft(paper.id));
  const [step, setStep] = useState(0);
  const [moreCards, setMoreCards] = useState(false);
  const [reply, setReply] = useState("");
  const [depthBusy, setDepthBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [finished, setFinished] = useState(false);
  const submitted = useRef<{id:string; answers:string[]} | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const handled = useRef(0);
  const depth = data.depths[paper.id] ?? "reference";
  const past = useMemo(() => data.sessions.filter(s => s.mode === "recall" && s.paperIds[0] === paper.id), [data.sessions, paper.id]);
  const written = answers.filter(a => a.trim()).length;

  useEffect(() => {
    if (!resume || resume.nonce === handled.current || resume.session.mode !== "recall" || resume.session.paperIds[0] !== paper.id) return;
    handled.current = resume.nonce;
    conversation.begin(resume.session);
    setView("review"); setFinished(Boolean(resume.session.completedAt));
  }, [resume, paper.id, conversation]);
  useEffect(() => {
    const pending = submitted.current;
    if (!pending || session?.id !== pending.id || !session.turns.length || conversation.saveError) return;
    if (JSON.stringify(readDraft(paper.id)) === JSON.stringify(pending.answers))
      writeDraft(paper.id, RECALL_PROMPTS.map(() => ""));
    submitted.current = null;
  }, [session?.id, session?.turns.length, paper.id, conversation.saveError]);

  const update = (value: string) => setAnswers(current => { const next = current.map((a, i) => i === step ? value : a); writeDraft(paper.id, next); return next; });
  const go = (next: number) => { setStep(next); queueMicrotask(() => field.current?.focus()); };
  const changeDepth = async (next: Depth) => {
    setDepthBusy(true); setNotice("");
    if (!(await save({ type: "depth", paperId: paper.id, depth: next }))) setNotice("Couldn't change the depth. Try again.");
    setDepthBusy(false);
  };
  const submit = () => {
    if (!written || run) return;
    const text = RECALL_PROMPTS.map((p, i) => `## ${p.title}\n${answers[i].trim() || "(no answer)"}`).join("\n\n");
    const id = crypto.randomUUID();
    submitted.current = {id, answers};
    conversation.begin({ id, mode: "recall", paperIds: [paper.id], turns: [], updatedAt: new Date().toISOString() });
    setView("review"); setFinished(false); setReply("");
    conversation.send(text, { generateCards: depth !== "reference" });
  };
  const again = () => { conversation.begin(null); setAnswers(readDraft(paper.id)); setStep(0); setView("write"); setFinished(false); };
  const canSuggest = depth !== "reference" && conversation.proposals.length === 0;
  const sendReply = () => { if (reply.trim()) { conversation.send(reply, {generateCards: moreCards && canSuggest}); setReply(""); setMoreCards(false); } };
  const paperMap = useMemo(() => new Map([[paper.id, paper]]), [paper]);
  const busy = conversation.saving || Boolean(run && (run.phase !== "failed" || run.retry === "same"));

  const header = <header className={styles.runHeader}>
    <div>
      <button className="text-button" onClick={onBack}><ArrowLeft size={14} /> All papers</button>
      <h2>{paperDisplayTitle(paper.title)}</h2>
      <p className={styles.lede}>{paper.authors} · {paper.year}</p>
    </div>
    <div className={styles.rowActions}>
      <DepthControl label="Study depth" value={depth} onChange={changeDepth} disabled={depthBusy} />
      <button className="button" onClick={() => onOpenPaper(paper.id)}>{fromReader ? <><ArrowLeft size={14} /> Return to paper</> : <><ExternalLink size={14} /> Open paper</>}</button>
    </div>
  </header>;

  if (view === "review" && session) return <div className={styles.stack}>
    {header}
    {notice && <p className={styles.fieldNote} role="alert">{notice}</p>}
    {depth === "reference" && !session.turns.length && <div className={styles.notice} data-kind="info"><p>This paper is a Reference, so no cards will be suggested. Raise it to Understand or Master and explain again to get cards.</p></div>}
    {conversation.saveError && <div className={styles.notice} role="alert" data-kind="error"><p>{conversation.saveError}</p>{conversation.canRetrySave && <button className="button small" onClick={conversation.retrySave}>Save again</button>}</div>}
    {!session.turns.length && (run?.phase === "failed" || run?.phase === "stalled") &&
      <button className="text-button" onClick={() => { conversation.begin(null); setView("write"); }}><ArrowLeft size={13} /> Edit my explanation</button>}
    <Transcript session={session} run={run} mode="recall" onRetry={conversation.retry} onRecheck={conversation.recheck} />
    <ProposalList busy={busy} proposals={conversation.proposals} papers={paperMap} concepts={data.concepts} added={conversation.added} onEdit={conversation.edit} onDismiss={conversation.dismiss} onAccept={conversation.accept} />
    {!run && session.turns.length > 0 && conversation.proposals.length === 0 && conversation.added === 0 && depth !== "reference" && !session.completedAt && session.turns.length === 1 &&
      <p className={styles.hint}><Sparkles size={13} /> No new cards to review. Suggestions need matching passages from a saved reading kit.</p>}
    {finished || session.completedAt ? <div className={styles.notice} data-kind="done"><p><CheckCircle2 size={15} /> Finished. It&apos;s saved in History.</p>
        <span className={styles.rowActions}><button className="button small" onClick={again}><RotateCcw size={13} /> Explain again</button><button className="button small primary" onClick={fromReader ? () => onOpenPaper(paper.id) : onBack}>{fromReader ? "Return to paper" : "Back to papers"}</button></span></div>
      : session.turns.length > 0 || run ? <>
        {canSuggest && <label className={styles.hint}>
          <input type="checkbox" checked={moreCards} disabled={busy} onChange={e => setMoreCards(e.target.checked)} />
          Suggest flashcards from this follow-up
        </label>}
        <Composer value={reply} onChange={setReply} onSend={sendReply} busy={busy || depthBusy} chips={FOLLOW_UPS} label="Follow up" placeholder="Push back, ask why, or ask for a re-quiz on a weak spot." />
        <div className={styles.rowActions}>
          <button className="button" disabled={!session.turns.length || busy} onClick={async () => setFinished(await conversation.complete())}><CheckCircle2 size={14} /> Finish</button>
          <button className="text-button" onClick={again} disabled={busy}><RotateCcw size={13} /> Start over</button>
        </div></>
      : null}
  </div>;

  const prompt = RECALL_PROMPTS[step];
  return <div className={styles.stack}>
    {header}
    {notice && <p className={styles.fieldNote} role="alert">{notice}</p>}
    <div className={styles.recallGrid}>
      <nav className={styles.steps} aria-label="Explain-back prompts">
        <p className={styles.stepsHead}>From memory only. The paper stays closed.</p>
        <ol>{RECALL_PROMPTS.map((p, i) => <li key={p.key}><button type="button" aria-current={i === step ? "step" : undefined} data-done={answers[i].trim() ? "" : undefined} onClick={() => go(i)}>
          <span className={styles.stepNum}>{answers[i].trim() ? <Check size={12} /> : i + 1}</span><span>{p.title}</span>
        </button></li>)}</ol>
        <div className={styles.stepsFoot}>
          <span className={styles.hint}>{written} of {RECALL_PROMPTS.length} written</span>
          <button className="button primary full" disabled={!written || depthBusy || Boolean(run)} onClick={submit}>Get critique</button>
          {depth === "reference" && <p className={styles.hint}>Reference papers get a critique but no cards.</p>}
        </div>
      </nav>
      <section className={styles.card}>
        <p className={styles.eyebrowText}>Prompt {step + 1} of {RECALL_PROMPTS.length}</p>
        <h3 className={styles.promptTitle}>{prompt.title}</h3>
        <p className={styles.lede}>{prompt.ask}</p>
        <DictationField key={prompt.key} value={answers[step]} onChange={update} rows={9} maxLength={PER_ANSWER} inputRef={el => { field.current = el; }}
          placeholder="Write it the way you'd say it to a colleague. Gaps are fine; they're what the critique is for." autoFocus />
        <div className={styles.rowActions}>
          <button className="button" disabled={step === 0} onClick={() => go(step - 1)}><ArrowLeft size={14} /> Back</button>
          {step < RECALL_PROMPTS.length - 1
            ? <button className="button primary" onClick={() => go(step + 1)}>Next <ArrowRight size={14} /></button>
            : <button className="button primary" disabled={!written || depthBusy || Boolean(run)} onClick={submit}>Get critique</button>}
        </div>
      </section>
    </div>
    {past.length > 0 && <section className={styles.card}>
      <h3>Earlier explanations</h3>
      <ul className={styles.list}>{past.slice(0, 4).map((s: LearningSession) => <li key={s.id} className={styles.listRow}>
        <div><strong>{shortDate(s.updatedAt)}</strong><small>{s.turns.length} exchange{s.turns.length === 1 ? "" : "s"} · {s.completedAt ? "finished" : "unfinished"} · {longDate(s.updatedAt)}</small></div>
        <button className="button small" onClick={() => { conversation.begin(s); setView("review"); setFinished(Boolean(s.completedAt)); }}>View</button>
      </li>)}</ul>
    </section>}
    <p className={styles.hint}><Pill kind="neutral">{DEPTHS.find(d => d.value === depth)!.label}</Pill> {DEPTHS.find(d => d.value === depth)!.hint}</p>
  </div>;
}
