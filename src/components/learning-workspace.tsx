"use client";
import type { PracticeSetup } from "@/lib/practice-selection";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { RotateCcw } from "lucide-react";
import { dueCards, type LearningSession } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { LoadingStatus } from "./loading-status";
import { ConceptsPanel, type ConceptFocus } from "./learning-concepts";
import { DictationToggle } from "./learning-dictation";
import { HistoryPanel } from "./learning-history";
import { PapersPanel } from "./learning-papers";
import { PracticePanel, type ResumeRequest } from "./learning-session";
import { TodayPanel, type LearningTab } from "./learning-today";
import { useLearning } from "./use-learning";
import styles from "./learning.module.css";

const TABS: { id: LearningTab; label: string }[] = [
  { id: "today", label: "Today" }, { id: "papers", label: "Papers" }, { id: "practice", label: "Sessions" },
  { id: "concepts", label: "Concepts" }, { id: "history", label: "History" },
];

export function LearningWorkspace({ papers, initialPaperId, onOpenPaper, onDueChange }: {
  papers: Paper[]; initialPaperId?: string; onOpenPaper: (id: string) => void; onDueChange: (count: number) => void;
}) {
  const { data, loading, error, save, reload, refresh, saveSession } = useLearning();
  const [tab, setTab] = useState<LearningTab>(initialPaperId ? "papers" : "today");
  const [visited, setVisited] = useState<Set<LearningTab>>(() => new Set([initialPaperId ? "papers" : "today"]));
  const [paperId, setPaperId] = useState<string | null>(initialPaperId ?? null);
  const [seenInitial, setSeenInitial] = useState(initialPaperId);
  const [setup, setSetup] = useState<(PracticeSetup & { nonce: number }) | null>(null);
  const [resume, setResume] = useState<ResumeRequest | null>(null);
  const [conceptFocus, setConceptFocus] = useState<ConceptFocus | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const nonce = useRef(0);
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  const go = (next: LearningTab) => {
    if (next === tab) return;
    window.dispatchEvent(new Event("afterimage:stop-dictation"));
    if (next === "history") void refresh();
    setTab(next);
    setVisited(current => current.has(next) ? current : new Set(current).add(next));
  };
  // A new initialPaperId (e.g. the reader's CTA) opens that paper's explain-back directly.
  if (seenInitial !== initialPaperId) {
    setSeenInitial(initialPaperId);
    if (initialPaperId) { setPaperId(initialPaperId); setTab("papers"); setVisited(current => new Set(current).add("papers")); }
  }

  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  const due = useMemo(() => dueCards(data, now).length, [data, now]);
  const report = useRef(onDueChange);
  useEffect(() => { report.current = onDueChange; });
  // Only a completed, error-free load counts as "opened"; later save errors keep the workspace on screen.
  const [opened, setOpened] = useState(false);
  if (!opened && !loading && !error) setOpened(true);
  useEffect(() => { if (opened) report.current(due); }, [due, opened]);

  const prepare = (options: PracticeSetup) => {
    setSetup({ ...options, nonce: ++nonce.current });
    setResume(null);
    go("practice");
    tabs.current.practice?.scrollIntoView({ block: "nearest" });
  };
  const resumeSession = (session: LearningSession) => {
    setResume({ session, nonce: ++nonce.current });
    if (session.mode === "recall") setPaperId(session.paperIds[0] ?? null);
    go(session.mode === "recall" ? "papers" : "practice");
  };
  const openConcept = (id: string) => { setConceptFocus({ id, nonce: ++nonce.current }); go("concepts"); };
  const newConcept = (paperId: string) => { setConceptFocus({ paperId, nonce: ++nonce.current }); go("concepts"); };
  const selectPaper = (id: string | null) => { setPaperId(id); if (id) setResume(null); };

  const keys = (event: KeyboardEvent) => {
    const index = TABS.findIndex(t => t.id === tab);
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : -1;
    if (next < 0 && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const target = TABS[(next + TABS.length) % TABS.length].id;
    go(target); tabs.current[target]?.focus();
  };

  if (!opened && loading) return <div className={styles.root}><div className={styles.loading}><LoadingStatus label="Opening your practice" detail="Loading your cards, concepts and sessions." /></div></div>;
  if (!opened) return <div className={styles.root}><div className={styles.empty} role="alert"><h3>Couldn&apos;t open your practice</h3><p>{error}</p>
    <button className="button" onClick={reload}><RotateCcw size={14} /> Try again</button></div></div>;

  return <div className={styles.root}>
    <header className={styles.header}>
      <div>
        <p className={styles.eyebrowText}>Learning</p>
        <h1>Research practice</h1>
        <p className={styles.lede}>Review cards, explain papers from memory, and test your ideas across papers.</p>
      </div>
      <DictationToggle />
    </header>
    <div className={styles.tabs} role="tablist" aria-label="Learning sections" onKeyDown={keys}>
      {TABS.map(t => <button key={t.id} ref={el => { tabs.current[t.id] = el; }} role="tab" id={`learning-tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`learning-panel-${t.id}`}
        tabIndex={tab === t.id ? 0 : -1} onClick={() => go(t.id)}>
        {t.label}{t.id === "today" && due > 0 && <span className={styles.badge} aria-label={`${due} due`}>{due}</span>}
      </button>)}
    </div>
    {error && <div className={styles.notice} role="alert" data-kind="error"><p>{error}</p><button className="button small" onClick={reload}><RotateCcw size={13} /> Reload</button></div>}
    {visited.has("today") && <div role="tabpanel" id="learning-panel-today" aria-labelledby="learning-tab-today" hidden={tab !== "today"}>
      <TodayPanel onPrepare={prepare} active={tab === "today"} data={data} papers={papers} save={save} onReload={reload} onOpenPaper={onOpenPaper} onOpenConcept={openConcept} onNavigate={go} /></div>}
    {visited.has("papers") && <div role="tabpanel" id="learning-panel-papers" aria-labelledby="learning-tab-papers" hidden={tab !== "papers"}>
      <PapersPanel readerPaperId={initialPaperId} refresh={refresh} saveSession={saveSession} onOpenConcept={openConcept} onNewConcept={newConcept} papers={papers} data={data} save={save} paperId={paperId} onSelect={selectPaper} resume={resume} onOpenPaper={onOpenPaper} /></div>}
    {visited.has("practice") && <div role="tabpanel" id="learning-panel-practice" aria-labelledby="learning-tab-practice" hidden={tab !== "practice"}>
      <PracticePanel setup={setup} refresh={refresh} saveSession={saveSession} papers={papers} data={data} save={save} resume={resume} onOpenPaper={onOpenPaper} /></div>}
    {visited.has("concepts") && <div role="tabpanel" id="learning-panel-concepts" aria-labelledby="learning-tab-concepts" hidden={tab !== "concepts"}>
      <ConceptsPanel onPrepare={prepare} data={data} papers={papers} save={save} focus={conceptFocus} onOpenPaper={onOpenPaper} /></div>}
    {visited.has("history") && <div role="tabpanel" id="learning-panel-history" aria-labelledby="learning-tab-history" hidden={tab !== "history"}>
      <HistoryPanel data={data} papers={papers} save={save} onResume={resumeSession} /></div>}
  </div>;
}
