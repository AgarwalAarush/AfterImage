"use client";
import type { PracticeSetup } from "@/lib/practice-selection";
import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Check, ExternalLink, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { retention, type Concept, type LearningAction, type LearningCard, type LearningData } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { paperDisplayTitle } from "./paper-card-copy";
import { dueLabel, meanRetention, Pill, Prose, RetentionPill, texSource, titleOf, whenLabel } from "./learning-common";
import styles from "./learning.module.css";

export type ConceptFocus = { nonce: number } & ({ id: string } | { paperId: string });
type TextField = "explanation" | "math" | "strengths" | "limitations" | "questions";
const FIELDS: { key: TextField; label: string; hint: string; rows: number }[] = [
  { key: "explanation", label: "Explanation", hint: "In your own words. Markdown works.", rows: 6 },
  { key: "math", label: "Math", hint: "LaTeX, e.g. \\mathrm{softmax}(QK^\\top/\\sqrt{d})V", rows: 3 },
  { key: "strengths", label: "Strengths", hint: "When is this the right tool?", rows: 3 },
  { key: "limitations", label: "Limitations", hint: "Where does it break or cost too much?", rows: 3 },
  { key: "questions", label: "Open questions", hint: "What do you still not understand?", rows: 3 },
];
const blank = (): Concept => ({ id: crypto.randomUUID(), name: "", explanation: "", math: "", strengths: "", limitations: "", questions: "", paperIds: [], relatedIds: [] });
type Sort = "name" | "review" | "weak";

function stats(concept: Concept, cards: LearningCard[]) {
  const own = cards.filter(c => c.conceptIds.includes(concept.id));
  return { cards: own, last: own.flatMap(c => c.lastReviewedAt ? [c.lastReviewedAt] : []).sort().at(-1), next: own.map(c => c.dueAt).sort()[0] as string | undefined, retention: meanRetention(own) };
}

function LinkPicker({ label, options, selected, onAdd, onRemove, onOpen, empty }: {
  label: string; options: { id: string; label: string; sub?: string }[]; selected: string[]; onAdd: (id: string) => void; onRemove?: (id: string) => void;
  onOpen?: (id: string) => void; empty: string;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = needle ? options.filter(o => !selected.includes(o.id) && `${o.label} ${o.sub ?? ""}`.toLowerCase().includes(needle)).slice(0, 6) : [];
  const byId = new Map(options.map(o => [o.id, o]));
  return <div className={styles.linkPicker}>
    <span className={styles.fieldLabel}>{label}</span>
    <div className={styles.chips}>
      {selected.map(id => <span key={id} className={styles.linkChip}>
        <button type="button" onClick={() => onOpen?.(id)} disabled={!onOpen}>{byId.get(id)?.label ?? "Removed"}</button>
        {onRemove && <button type="button" onClick={() => onRemove(id)} aria-label={`Remove ${byId.get(id)?.label ?? "link"}`}><X size={11} /></button>}
      </span>)}
      {!selected.length && <span className={styles.hint}>{empty}</span>}
    </div>
    {onRemove && <div className={styles.linkSearch}>
      <label className={styles.search}><Search size={14} aria-hidden="true" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder={`Add ${label.toLowerCase()}…`} aria-label={`Search ${label.toLowerCase()}`} /></label>
      {matches.length > 0 && <ul className={styles.linkMenu}>{matches.map(m => <li key={m.id}><button type="button" onClick={() => { onAdd(m.id); setQuery(""); }}><strong>{m.label}</strong>{m.sub && <small>{m.sub}</small>}</button></li>)}</ul>}
    </div>}
  </div>;
}

export function ConceptsPanel({ onPrepare, data, papers, save, focus, onOpenPaper }: {
  onPrepare: (options: PracticeSetup) => void; data: LearningData; papers: Paper[]; save: (action: LearningAction, original?: Concept) => Promise<boolean>; focus: ConceptFocus | null; onOpenPaper: (id: string) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const original = useRef<Concept | undefined>(undefined);
  const [draft, setDraft] = useState<Concept | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const handled = useRef(0);
  const paperMap = useMemo(() => new Map(papers.map(p => [p.id, p])), [papers]);
  const selected = data.concepts.find(c => c.id === selectedId);
  const dirty = Boolean(draft && (isNew ? Boolean(draft.name.trim() || FIELDS.some(f => draft[f.key].trim()) || draft.paperIds.length || draft.relatedIds.length) : JSON.stringify(draft) !== JSON.stringify(selected)));

  const confirmLeave = () => !dirty || window.confirm("Discard your unsaved changes?");
  const select = (id: string | null) => {
    if (!confirmLeave()) return;
    setSelectedId(id); setDraft(null); setIsNew(false); setError("");
  };
  useEffect(() => {
    if (saving || !focus || focus.nonce === handled.current) return;
    handled.current = focus.nonce;
    if (!confirmLeave()) return;
    const creating = "paperId" in focus;
    setSelectedId(creating ? null : focus.id);
    setDraft(creating ? { ...blank(), paperIds: [focus.paperId] } : null);
    setIsNew(creating); setError(""); setQuery("");
  }, [focus, saving]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = data.concepts.filter(c => !needle || [c.name, c.explanation, c.math, c.strengths, c.limitations, c.questions, ...c.paperIds.map(id => paperMap.get(id)?.title)].join(" ").toLowerCase().includes(needle))
      .map(c => ({ concept: c, ...stats(c, data.cards) }));
    const far = "9999";
    return list.sort((a, b) => sort === "review" ? (a.next ?? far).localeCompare(b.next ?? far) || a.concept.name.localeCompare(b.concept.name)
      : sort === "weak" ? (a.retention ?? 2) - (b.retention ?? 2) || a.concept.name.localeCompare(b.concept.name) : a.concept.name.localeCompare(b.concept.name));
  }, [data.concepts, data.cards, paperMap, query, sort]);

  const create = () => { if (!confirmLeave()) return; setDraft(blank()); setIsNew(true); setSelectedId(null); setError(""); };
  const edit = () => { if (selected) { original.current = selected; setDraft({ ...selected }); setIsNew(false); setError(""); } };
  const commit = async () => {
    if (!draft || saving) return;
    if (!isNew && JSON.stringify(original.current) !== JSON.stringify(selected))
      return setError("This concept changed or was deleted elsewhere. Copy your edits before closing this draft.");
    const name = draft.name.trim();
    if (!name) return setError("Give the concept a name.");
    setSaving(true); setError("");
    const concept = { ...draft, name, relatedIds: draft.relatedIds.filter(id => id !== draft.id) };
    const ok = await save({ type: "concept", concept }, isNew ? undefined : original.current);
    setSaving(false);
    if (!ok) return setError("Couldn't save this concept. Your edits are still here; try again.");
    // A user can keep typing while the submitted snapshot is in flight.
    // Only close the editor if it still holds that exact snapshot.
    original.current = concept;
    setSelectedId(draft.id);
    setIsNew(false);
    setDraft(current => current === draft ? null : current);
  };
  const remove = async () => {
    if (!selected || !window.confirm(`Delete “${selected.name}”? Its flashcards stay, unlinked from this concept.`)) return;
    setSaving(true);
    const ok = await save({ type: "deleteConcept", id: selected.id });
    setSaving(false);
    if (ok) { setSelectedId(null); setDraft(null); } else setError("Couldn't delete this concept.");
  };

  return <div className={styles.conceptsGrid}>
    <aside className={styles.conceptList}>
      <div className={styles.conceptListHead}>
        <label className={styles.search}><Search size={15} aria-hidden="true" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search concepts" aria-label="Search concepts" /></label>
        <button className="button small primary" disabled={saving} onClick={create}><Plus size={14} /> New</button>
      </div>
      <div className={styles.filters} role="group" aria-label="Sort concepts">
        {([["name", "A–Z"], ["review", "Next review"], ["weak", "Weakest"]] as const).map(([key, label]) => <button key={key} aria-pressed={sort === key} onClick={() => setSort(key)}>{label}</button>)}
      </div>
      <ul>{rows.map(({ concept, next, retention: r, cards }) => <li key={concept.id}>
        <button className={styles.conceptRow} disabled={saving} data-active={concept.id === selectedId || undefined} onClick={() => select(concept.id)}>
          <strong>{concept.name}</strong>
          <small>{cards.length ? `${cards.length} card${cards.length === 1 ? "" : "s"} · next ${next ? whenLabel(next).toLowerCase() : "—"}` : "No cards yet"}</small>
          {r !== null && <RetentionPill value={r} />}
        </button>
      </li>)}</ul>
      {!rows.length && <p className={styles.pickerEmpty}>{data.concepts.length ? "No concepts match." : "Concepts are the ideas that recur across papers. Capture one to start."}</p>}
    </aside>
    <section className={styles.conceptDetail}>
      {draft ? <ConceptEditor draft={draft} setDraft={setDraft} papers={papers} data={data} isNew={isNew} saving={saving} error={error} dirty={dirty}
        onCancel={() => { if (confirmLeave()) { setDraft(null); setIsNew(false); setError(""); } }} onSave={() => void commit()} onOpenPaper={onOpenPaper} />
        : selected ? <ConceptView onPrepare={onPrepare} concept={selected} data={data} papers={papers} paperMap={paperMap} error={error} saving={saving} save={save}
          onEdit={edit} onDelete={() => void remove()} onSelect={select} onOpenPaper={onOpenPaper} />
        : <div className={styles.empty}><BookOpen size={22} /><h3>{data.concepts.length ? "Choose a concept" : "Build your concept map"}</h3>
            <p>Each concept holds your explanation, the math, where it works and where it fails, and links to the papers and flashcards behind it.</p>
            <button className="button primary" onClick={create}><Plus size={14} /> New concept</button></div>}
    </section>
  </div>;
}

function ConceptEditor({ draft, setDraft, papers, data, isNew, saving, error, dirty, onCancel, onSave, onOpenPaper }: {
  draft: Concept; setDraft: (concept: Concept) => void; papers: Paper[]; data: LearningData; isNew: boolean; saving: boolean; error: string; dirty: boolean;
  onCancel: () => void; onSave: () => void; onOpenPaper: (id: string) => void;
}) {
  const set = (patch: Partial<Concept>) => setDraft({ ...draft, ...patch });
  return <form className={styles.editor} onSubmit={e => { e.preventDefault(); onSave(); }}
    onKeyDown={e => { if (e.key === "s" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSave(); } }}>
    <header className={styles.editorHead}>
      <input className={styles.titleInput} value={draft.name} onChange={e => set({ name: e.target.value })} placeholder="Concept name" aria-label="Concept name" maxLength={120} autoFocus={isNew} />
      <div className={styles.rowActions}>
        {dirty && <span className={styles.hint}>Unsaved</span>}
        <button type="button" className="button" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" className="button primary" disabled={saving || !draft.name.trim()}><Check size={14} /> {saving ? "Saving…" : "Save"}</button>
      </div>
    </header>
    {error && <p className={styles.fieldNote} role="alert">{error}</p>}
    {FIELDS.map(field => <div key={field.key} className={styles.field}>
      <label className={styles.fieldLabel} htmlFor={`concept-${field.key}`}>{field.label}<small>{field.hint}</small></label>
      <textarea id={`concept-${field.key}`} className={`${styles.input}${field.key === "math" ? ` ${styles.mono}` : ""}`} rows={field.rows} maxLength={24000} value={draft[field.key]} onChange={e => set({ [field.key]: e.target.value })} />
      {field.key === "math" && draft.math.trim() && <div className={styles.preview}><span className={styles.eyebrowText}>Preview</span><Prose text={texSource(draft.math)} compact /></div>}
    </div>)}
    <LinkPicker label="Papers" options={papers.map(p => ({ id: p.id, label: paperDisplayTitle(p.title), sub: `${p.authors} · ${p.year}` }))} selected={draft.paperIds}
      onAdd={id => set({ paperIds: [...draft.paperIds, id] })} onRemove={id => set({ paperIds: draft.paperIds.filter(x => x !== id) })} onOpen={onOpenPaper} empty="Not linked to any paper yet." />
    <LinkPicker label="Related concepts" options={data.concepts.filter(c => c.id !== draft.id).map(c => ({ id: c.id, label: c.name }))} selected={draft.relatedIds}
      onAdd={id => set({ relatedIds: [...draft.relatedIds, id] })} onRemove={id => set({ relatedIds: draft.relatedIds.filter(x => x !== id) })} empty="No related concepts yet." />
  </form>;
}

function ConceptView({ onPrepare, concept, data, papers, paperMap, error, saving, save, onEdit, onDelete, onSelect, onOpenPaper }: {
  onPrepare: (options: PracticeSetup) => void; concept: Concept; data: LearningData; papers: Paper[]; paperMap: Map<string, Paper>; error: string; saving: boolean;
  save: (action: LearningAction) => Promise<boolean>; onEdit: () => void; onDelete: () => void; onSelect: (id: string) => void; onOpenPaper: (id: string) => void;
}) {
  const info = stats(concept, data.cards);
  const paperIds = concept.paperIds.filter(id => paperMap.has(id));
  const byId = new Map(data.concepts.map(c => [c.id, c]));
  const backlinks = data.concepts.filter(c => c.id !== concept.id && c.relatedIds.includes(concept.id) && !concept.relatedIds.includes(c.id));
  const related = [...concept.relatedIds.filter(id => byId.has(id)), ...backlinks.map(c => c.id)];
  return <article className={styles.view}>
    <header className={styles.editorHead}>
      <h2>{concept.name}</h2>
      <div className={styles.rowActions}>
        <button className="button" onClick={onEdit}><Pencil size={14} /> Edit</button>
        <button className="icon-button" onClick={onDelete} disabled={saving} aria-label="Delete concept" title="Delete concept"><Trash2 size={15} /></button>
      </div>
    </header>
    {error && <p className={styles.fieldNote} role="alert">{error}</p>}
    <div className={styles.reviewStrip}>
      {info.cards.length ? <>
        <span><small>Last review</small><b>{info.last ? whenLabel(info.last) : "—"}</b></span>
        <span><small>Next review</small><b>{info.next ? `${whenLabel(info.next)}` : "—"}</b></span>
        <span><small>Retention</small><RetentionPill value={info.retention} /></span>
        <span><small>Flashcards</small><b>{info.cards.length}</b></span>
      </> : <span className={styles.hint}>No flashcards linked yet. Add one below, or link suggested cards to this concept when you accept them.</span>}
    </div>
    {paperIds.length > 0 && <div className={styles.rowActions}>
      <button className="button small" onClick={() => onPrepare({mode: "interview", paperIds})}>Interview me</button>
      {paperIds.length > 1 && <button className="button small" onClick={() => onPrepare({mode: "synthesis", paperIds})}>Compare linked papers</button>}
    </div>}
    {FIELDS.map(field => concept[field.key].trim()
      ? <section key={field.key} className={styles.noteSection}><h3>{field.label}</h3><Prose text={field.key === "math" ? texSource(concept.math) : concept[field.key]} /></section>
      : <section key={field.key} className={styles.noteSection} data-empty><h3>{field.label}</h3><button className="text-button" onClick={onEdit}><Plus size={12} /> Add</button></section>)}
    <section className={styles.noteSection}>
      <h3>Papers</h3>
      <div className={styles.chips}>{concept.paperIds.map(id => <button key={id} className={styles.paperChip} onClick={() => onOpenPaper(id)}>{titleOf(paperMap, id)} <ExternalLink size={11} /></button>)}
        {!concept.paperIds.length && <span className={styles.hint}>Not linked to a paper.</span>}</div>
    </section>
    <section className={styles.noteSection}>
      <h3>Related concepts</h3>
      <div className={styles.chips}>{related.map(id => <button key={id} className={styles.conceptChip} onClick={() => onSelect(id)}>{byId.get(id)?.name}</button>)}
        {!related.length && <span className={styles.hint}>None linked yet.</span>}</div>
    </section>
    <ConceptCards key={concept.id} available={data.cards} concept={concept} cards={info.cards} papers={papers} paperMap={paperMap} save={save} />
  </article>;
}

function ConceptCards({ concept, cards, papers, paperMap, save, available }: {
  available: LearningCard[];
  concept: Concept; cards: LearningCard[]; papers: Paper[]; paperMap: Map<string, Paper>; save: (action: LearningAction) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [paperId, setPaperId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = [...papers.filter(p => concept.paperIds.includes(p.id)), ...papers.filter(p => !concept.paperIds.includes(p.id))];
  const chosen = paperId || options[0]?.id || "";
  const add = async () => {
    if (!question.trim() || !answer.trim() || !chosen) return;
    setBusy(true); setError("");
    const ok = await save({ type: "cards", cards: [{ id: crypto.randomUUID(), paperId: chosen, conceptIds: [concept.id], question: question.trim(), answer: answer.trim() }] });
    setBusy(false);
    if (!ok) return setError("Couldn't add the card. Try again.");
    setQuestion(""); setAnswer(""); setAdding(false);
  };
  const toggleCard = async (c: LearningCard) => {
    const {id, paperId, sourceId, question, answer} = c;
    const conceptIds = c.conceptIds.includes(concept.id) ? c.conceptIds.filter(key => key !== concept.id) : [...c.conceptIds, concept.id];
    setBusy(true); setError("");
    const ok = await save({type:"cards", cards:[{id, paperId, sourceId, question, answer, conceptIds}]});
    setBusy(false);
    if (!ok) setError("Could not update this card’s links.");
  };
  const remove = async (id: string) => {
    if (!window.confirm("Delete this flashcard?")) return;
    if (!(await save({ type: "deleteCard", id }))) setError("Couldn't delete the card.");
  };
  return <section className={styles.noteSection}>
    <div className={styles.sectionRow}><h3>Flashcards</h3>{!adding && <button className="text-button" onClick={() => setAdding(true)} disabled={!papers.length}><Plus size={12} /> Add card</button>}</div>
    {error && <p className={styles.fieldNote} role="alert">{error}</p>}
    {available.length > cards.length && <LinkPicker label="Existing cards" options={available.filter(c => !c.conceptIds.includes(concept.id)).map(c => ({id:c.id, label:c.question, sub:titleOf(paperMap,c.paperId)}))}
      selected={[]} onAdd={id => {const c=available.find(c => c.id===id); if (c && !busy && !c.conceptIds.includes(concept.id)) void toggleCard(c);}}
      onRemove={() => {}} empty="Search for a saved question to link it." />}
    <ul className={styles.cardList}>{cards.map(card => <li key={card.id}>
      <details><summary><span>{card.question}</span><Pill kind="neutral">{dueLabel(card)}</Pill></summary>
        <div className={styles.cardBody}><Prose text={card.answer} compact />
          <div className={styles.rowActions}><span className={styles.hint}>{titleOf(paperMap, card.paperId)}{card.lastReviewedAt ? ` · ${Math.round(retention(card) * 100)}% retention` : " · not reviewed yet"}</span>
            <button className="text-button" disabled={busy} onClick={() => void toggleCard(card)}>Unlink</button>
            <button className="text-button" onClick={() => void remove(card.id)}><Trash2 size={12} /> Delete</button></div></div>
      </details></li>)}</ul>
    {adding && <form className={styles.addCard} onSubmit={e => { e.preventDefault(); void add(); }}>
      <label className={styles.fieldLabel}>Question<textarea className={styles.input} rows={2} maxLength={500} value={question} onChange={e => setQuestion(e.target.value)} autoFocus /></label>
      <label className={styles.fieldLabel}>Answer<textarea className={styles.input} rows={3} maxLength={2400} value={answer} onChange={e => setAnswer(e.target.value)} /></label>
      <label className={styles.fieldLabel}>Source paper<select className={styles.input} value={chosen} onChange={e => setPaperId(e.target.value)}>{options.map(p => <option key={p.id} value={p.id}>{paperDisplayTitle(p.title)}</option>)}</select></label>
      <div className={styles.rowActions}><button className="button small primary" type="submit" disabled={busy || !question.trim() || !answer.trim()}>{busy ? "Adding…" : "Add card"}</button><button type="button" className="button small" onClick={() => setAdding(false)}>Cancel</button></div>
      <p className={styles.hint}>New cards first come due tomorrow.</p>
    </form>}
  </section>;
}
