"use client";
import { useMemo, useState } from "react";
import { Search, Trash2 } from "lucide-react";
import type { LearningAction, LearningData, LearningMode, LearningSession } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { longDate, MODES, Pill, titleOf } from "./learning-common";
import { Transcript } from "./learning-session";
import styles from "./learning.module.css";

const noop = () => {};
export function HistoryPanel({ data, papers, save, onResume }: {
  data: LearningData; papers: Paper[]; save: (action: LearningAction) => Promise<boolean>; onResume: (session: LearningSession) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LearningMode | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const paperMap = useMemo(() => new Map(papers.map(p => [p.id, p])), [papers]);
  const sessions = useMemo(() => {
    const term = query.toLowerCase().trim();
    const matches = (text?: string) => text?.toLowerCase().includes(term);
    return data.sessions.filter(s => (filter === "all" || s.mode === filter) &&
      (!term || matches(s.focus) || matches(s.pending?.input) || matches(s.failed?.input) ||
        s.paperIds.some(id => matches(titleOf(paperMap, id))) ||
        s.turns.some(t => matches(t.input) || matches(t.answer))));
  }, [data.sessions, filter, paperMap, query]);
  const selected = sessions.find(s => s.id === selectedId);
  const remove = async (session: LearningSession) => {
    if (!window.confirm("Remove this session from practice history? The assistant retains its separate conversation record.")) return;
    setBusy(true); setError("");
    if (await save({ type: "deleteSession", id: session.id })) setSelectedId(null); else setError("Couldn't delete this session.");
    setBusy(false);
  };
  return <div className={styles.stack}>
    <header className={styles.sectionHeader}><div><h2>History</h2><p className={styles.lede}>Every explain-back, interview, synthesis and implementation session, saved as it happens.</p></div></header>
    <label className={styles.search}><Search size={15} aria-hidden="true" />
      <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search papers, questions and tutor feedback" aria-label="Search history" />
    </label>
    <div className={styles.filters} role="group" aria-label="Filter sessions">
      {(["all", "recall", "interview", "synthesis", "implementation"] as const).map(key => <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{key === "all" ? "All" : MODES[key].label}</button>)}
    </div>
    {!data.sessions.length ? <div className={styles.empty}><h3>No sessions yet</h3><p>Explain a paper back or start a practice session. It will appear here.</p></div>
      : <div className={styles.historyGrid}>
        <ul className={styles.historyList}>{sessions.map(s => <li key={s.id}>
          <button data-active={s.id === selectedId || undefined} onClick={() => { setSelectedId(s.id); setError(""); }}>
            <span className={styles.historyTop}><strong>{MODES[s.mode].label}</strong><Pill kind={s.completedAt ? "good" : "mid"}>{s.completedAt ? "Finished" : "Open"}</Pill></span>
            <small>{s.paperIds.map(id => titleOf(paperMap, id)).join(" · ")}</small>
            {s.focus && <small>{s.focus}</small>}
            <small>{longDate(s.updatedAt)} · {s.turns.length} exchange{s.turns.length === 1 ? "" : "s"}</small>
          </button></li>)}
          {!sessions.length && <li className={styles.pickerEmpty}>No matching sessions.</li>}
        </ul>
        <section className={styles.historyDetail}>
          {selected ? <>
            <header className={styles.editorHead}>
              <div><h3>{MODES[selected.mode].label}</h3><p className={styles.hint}>{selected.paperIds.map(id => titleOf(paperMap, id)).join(" · ")} · {longDate(selected.updatedAt)}</p></div>
              <div className={styles.rowActions}>
                {(!selected.completedAt || selected.suggestions?.length) ? <button className="button primary small" onClick={() => onResume(selected)}>{selected.completedAt ? "Review suggestions" : "Resume"}</button> : null}
                <button className="icon-button" onClick={() => void remove(selected)} disabled={busy} aria-label="Delete session" title="Delete session"><Trash2 size={15} /></button>
              </div>
            </header>
            {error && <p className={styles.fieldNote} role="alert">{error}</p>}
            {selected.pending && <p className={styles.hint}>Resume to retrieve the latest tutor response.</p>}
            {selected.failed && <p className={styles.hint}>The tutor couldn’t finish. Resume to retry.</p>}
            <Transcript session={selected} run={null} mode={selected.mode} onRetry={noop} onRecheck={noop} follow={false} />
          </> : <div className={styles.empty}><p>Select a session to read it back.</p></div>}
        </section>
      </div>}
  </div>;
}
