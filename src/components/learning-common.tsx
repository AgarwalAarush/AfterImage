"use client";
import "katex/dist/katex.min.css";
import { memo, type ReactNode } from "react";
import { retention, type Depth, type LearningCard, type LearningMode, type LearningSession } from "@/lib/learning";
import type { Paper } from "@/lib/types";
import { AssistantMarkdown, type CitationHandlers } from "./assistant-answer";
import { paperDisplayTitle } from "./paper-card-copy";
import styles from "./learning.module.css";

const noCitations: CitationHandlers = { show() {}, hide() {}, keep() {}, current: null };

/** Tutor answers and notes share the reader's Markdown and KaTeX renderer. Links are inert by design. */
export const Prose = memo(function Prose({ text, compact }: { text: string; compact?: boolean }) {
  return <div className={`assistant-answer ${styles.prose}${compact ? ` ${styles.proseCompact}` : ""}`}>
    <AssistantMarkdown text={text} sources={[]} citation={noCitations} />
  </div>;
});

/** A bare LaTeX string becomes display math; text that already carries delimiters renders as written. */
export function texSource(tex: string) {
  const text = tex.trim();
  return !text || /\$|\\\(|\\\[/.test(text) ? text : `$$\n${text}\n$$`;
}

export const DEPTHS: { value: Depth; label: string; hint: string }[] = [
  { value: "reference", label: "Reference", hint: "Keep for lookup. No automatic cards." },
  { value: "understand", label: "Understand", hint: "Know the idea and the evidence. Cards follow an explain-back." },
  { value: "master", label: "Master", hint: "Rebuild it and teach it. Cards follow an explain-back." },
];
export const depthLabel = (depth: Depth) => DEPTHS.find(item => item.value === depth)!.label;

export const MODES: Record<LearningMode, { label: string; cadence: string; minutes: number; days?: number; blurb: string }> = {
  recall: { label: "Explain back", cadence: "After each paper", minutes: 10, blurb: "Rebuild a paper from memory in eight prompts, then get a critique." },
  interview: { label: "Technical interview", cadence: "Weekly", minutes: 30, days: 7, blurb: "A tutor probes your understanding with scenario questions and follow-ups." },
  synthesis: { label: "Synthesis", cadence: "Monthly", minutes: 60, days: 30, blurb: "Connect several papers: compare assumptions, reconcile results, find open questions." },
  implementation: { label: "Implementation exercise", cadence: "Occasional", minutes: 120, blurb: "Implement a method from a paper and check it against a small test case." },
};

export const RECALL_PROMPTS: { key: string; title: string; ask: string }[] = [
  { key: "motivation", title: "Motivation", ask: "What problem does this paper attack, and why did it matter?" },
  { key: "prior", title: "Prior work", ask: "What did people do before, and where did it fall short?" },
  { key: "insight", title: "Core insight", ask: "What is the one idea that makes this work?" },
  { key: "mechanism", title: "Mechanism", ask: "Walk through how it works. Include the math you can recall." },
  { key: "evidence", title: "Evidence", ask: "What experiments or proofs support it, and how strong are they?" },
  { key: "limitations", title: "Limitations", ask: "Where does it break, cost too much, or overreach?" },
  { key: "connections", title: "Connections", ask: "How does it relate to other papers and concepts you know?" },
  { key: "ideas", title: "Ideas", ask: "What would you try next, change, or test?" },
];

const DAY = 86_400_000;
const startOfDay = (time: number) => { const d = new Date(time); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export const dayDiff = (iso: string, now = Date.now()) => Math.round((startOfDay(Date.parse(iso)) - startOfDay(now)) / DAY);
export function whenLabel(iso: string, now = Date.now()) {
  const days = dayDiff(iso, now);
  return days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : days > 1 ? `In ${days} days` : `${-days} days ago`;
}
export const shortDate = (iso: string) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(iso));
export const longDate = (iso: string) => new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
export function dueLabel(card: LearningCard, now = Date.now()) {
  if (Date.parse(card.dueAt) <= now) { const days = -dayDiff(card.dueAt, now); return days > 0 ? `${days} day${days === 1 ? "" : "s"} overdue` : "Due today"; }
  return whenLabel(card.dueAt, now);
}

/** Mean scheduling estimate over cards that have actually been reviewed; null when there is no history. */
export function meanRetention(cards: LearningCard[], now = Date.now()) {
  const seen = cards.filter(card => card.lastReviewedAt);
  return seen.length ? seen.reduce((sum, card) => sum + retention(card, now), 0) / seen.length : null;
}
export const tone = (value: number) => value >= 0.8 ? "good" : value >= 0.5 ? "mid" : "low";

export function RetentionPill({ value, label = "Retention" }: { value: number | null; label?: string }) {
  if (value === null) return <span className={`${styles.pill} ${styles.pillNeutral}`}>New</span>;
  const t = tone(value);
  return <span className={`${styles.pill} ${t === "good" ? styles.pillGood : t === "mid" ? styles.pillMid : styles.pillLow}`} title={`${label} is a scheduling estimate, not a measurement.`}>{Math.round(value * 100)}% {label.toLowerCase()}</span>;
}
export function Pill({ children, kind = "neutral" }: { children: ReactNode; kind?: "neutral" | "good" | "mid" | "low" | "accent" }) {
  const cls = { neutral: styles.pillNeutral, good: styles.pillGood, mid: styles.pillMid, low: styles.pillLow, accent: styles.pillAccent }[kind];
  return <span className={`${styles.pill} ${cls}`}>{children}</span>;
}

export const titleOf = (papers: Map<string, Paper>, id: string) => {
  const paper = papers.get(id);
  return paper ? paperDisplayTitle(paper.title) : "Removed paper";
};

/** Most recent time each paper was practised in a session that actually ran. */
export function lastCovered(sessions: LearningSession[]) {
  const covered = new Map<string, string>();
  for (const session of sessions) {
    if (!session.turns.length) continue;
    for (const id of session.paperIds) if (!covered.get(id) || covered.get(id)! < session.updatedAt) covered.set(id, session.updatedAt);
  }
  return covered;
}
export function lastCompleted(sessions: LearningSession[], mode: LearningMode) {
  return sessions.filter(s => s.mode === mode && s.completedAt).map(s => s.completedAt!).sort().at(-1);
}
/** Days until the next session of this cadence is due; negative when overdue, null when no cadence applies. */
export function cadenceDue(sessions: LearningSession[], mode: LearningMode, now = Date.now()) {
  const days = MODES[mode].days;
  if (!days) return null;
  const last = lastCompleted(sessions, mode);
  return last ? Math.ceil((Date.parse(last) + days * DAY - now) / DAY) : -1;
}

export function normalizeQuestion(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function Spinner({ label }: { label?: string }) {
  return <span className={styles.spinner} role="status"><span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>{label && <span>{label}</span>}</span>;
}
