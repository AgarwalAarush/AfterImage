"use client";
import { useMemo, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import type { Depth, LearningAction, LearningData } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { paperDisplayTitle } from "./paper-card-copy";
import { depthLabel, lastCovered, Pill, shortDate } from "./learning-common";
import { DepthControl, RecallView } from "./learning-recall";
import type { SessionStore } from "./use-learning";
import type { ResumeRequest } from "./learning-session";
import styles from "./learning.module.css";

const ORDER: Record<Depth, number> = { master: 0, understand: 1, reference: 2 };

export function PapersPanel({ readerPaperId, papers, data, save, paperId, onSelect, resume, onOpenPaper, onOpenConcept, onNewConcept, refresh, saveSession }: SessionStore & {
  readerPaperId?: string; onOpenConcept: (id: string) => void; onNewConcept: (paperId: string) => void;
  papers: Paper[]; data: LearningData; save: (action: LearningAction) => Promise<boolean>; paperId: string | null;
  onSelect: (id: string | null) => void; resume: ResumeRequest | null; onOpenPaper: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Depth | "all">("all");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const covered = useMemo(() => lastCovered(data.sessions.filter(s => s.mode === "recall")), [data.sessions]);
  const now = Math.floor(Date.now() / 60000) * 60000;
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return papers.map(paper => {
      const cards = data.cards.filter(c => c.paperId === paper.id);
      const concepts = data.concepts.filter(c => c.paperIds.includes(paper.id));
      return { paper, concepts, depth: data.depths[paper.id] ?? "reference" as Depth, cards: cards.length, due: cards.filter(c => Date.parse(c.dueAt) <= now).length };
    }).filter(row => (filter === "all" || row.depth === filter) && (!needle || `${row.paper.title} ${row.paper.authors} ${row.paper.topics.join(" ")} ${row.concepts.map(c => c.name).join(" ")}`.toLowerCase().includes(needle)))
      .sort((a, b) => ORDER[a.depth] - ORDER[b.depth] || a.paper.title.localeCompare(b.paper.title));
  }, [papers, data.cards, data.depths, data.concepts, query, filter, now]);
  const counts = useMemo(() => ({ all: papers.length, reference: 0, understand: 0, master: 0, ...Object.fromEntries((["reference", "understand", "master"] as Depth[]).map(d => [d, papers.filter(p => (data.depths[p.id] ?? "reference") === d).length])) }), [papers, data.depths]);

  const active = paperId ? papers.find(p => p.id === paperId) : undefined;
  if (active) return <RecallView fromReader={active.id === readerPaperId} refresh={refresh} saveSession={saveSession} key={active.id} paper={active} data={data} save={save} resume={resume} onBack={() => onSelect(null)} onOpenPaper={onOpenPaper} />;

  const setDepth = async (id: string, depth: Depth) => {
    setBusy(id); setError("");
    if (!(await save({ type: "depth", paperId: id, depth }))) setError("Couldn't change that paper's depth. Try again.");
    setBusy(null);
  };
  return <div className={styles.stack}>
    <header className={styles.sectionHeader}>
      <div><h2>Papers</h2><p className={styles.lede}>Decide how deeply you want to know each paper. Choose Understand or Master for card suggestions after recall.</p></div>
    </header>
    <div className={styles.toolbar}>
      <label className={styles.search}><Search size={15} aria-hidden="true" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Paper, author or concept" aria-label="Search papers" /></label>
      <div className={styles.filters} role="group" aria-label="Filter by depth">
        {(["all", "master", "understand", "reference"] as const).map(key => <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{key === "all" ? "All" : depthLabel(key)} <span>{counts[key]}</span></button>)}
      </div>
    </div>
    {error && <p className={styles.fieldNote} role="alert">{error}</p>}
    {!papers.length ? <div className={styles.empty}><h3>No papers yet</h3><p>Save a paper to your library, then come back to explain it from memory.</p></div>
      : !rows.length ? <div className={styles.empty}><h3>No matches</h3><p>Try a different search or filter.</p></div>
      : <ul className={styles.paperList}>{rows.map(({ paper, depth, cards, due, concepts }) => <li key={paper.id} className={styles.paperRow}>
        <div className={styles.paperMain}>
          <h3>{paperDisplayTitle(paper.title)}</h3>
          <p>{paper.authors} · {paper.year}</p>
          <div className={styles.paperMeta}>
            {concepts.map(c => <button key={c.id} className={styles.conceptChip} onClick={() => onOpenConcept(c.id)}>{c.name}</button>)}
            <button className="text-button" onClick={() => onNewConcept(paper.id)}>+ New concept</button>
            {cards > 0 ? <Pill kind={due ? "mid" : "neutral"}>{cards} card{cards === 1 ? "" : "s"}{due ? ` · ${due} due` : ""}</Pill> : depth !== "reference" ? <Pill kind="neutral">No cards yet</Pill> : null}
            <span>{covered.get(paper.id) ? `Explained ${shortDate(covered.get(paper.id)!)}` : depth === "reference" ? "" : "Not explained yet"}</span>
          </div>
        </div>
        <div className={styles.paperActions}>
          <DepthControl label={`Depth for ${paperDisplayTitle(paper.title)}`} value={depth} onChange={d => void setDepth(paper.id, d)} disabled={busy === paper.id} />
          <div className={styles.rowActions}>
            <button className="button small primary" onClick={() => onSelect(paper.id)}>Explain from memory</button>
            <button className="icon-button" onClick={() => onOpenPaper(paper.id)} aria-label={`Open ${paperDisplayTitle(paper.title)}`} title="Open paper"><ExternalLink size={15} /></button>
          </div>
        </div>
      </li>)}</ul>}
  </div>;
}
