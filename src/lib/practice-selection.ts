import type { LearningData, LearningMode } from "./learning";
import type { Paper } from "./types";

export type PracticeSetup = {
  mode: Exclude<LearningMode, "recall">;
  paperIds?: string[];
};

export const pickLimit = { interview: 4, synthesis: 12, implementation: 3 };

// Rank locally. The model only receives the papers chosen on the confirmation
// screen. A concept's text and the user's card solutions stay private.
export function practiceSelection(papers: Pick<Paper, "id" | "title" | "topics">[], data: LearningData,
  {mode, paperIds}: PracticeSetup, now = Date.now()) {
  const pool = paperIds && new Set(paperIds);
  const eligible = papers.filter(p => !pool || pool.has(p.id));
  const count = pool ? pickLimit[mode] : mode === "synthesis" ? 4 : mode === "interview" ? 2 : 1;
  const recentMisses = new Set(data.cards.filter(c =>
    (c.lastGrade === "again" || c.lastGrade === "hard") && c.lastReviewedAt &&
    Date.parse(c.lastReviewedAt) >= now - 90 * 86_400_000).map(c => c.paperId));
  const last = new Map<string, string>();
  for (const s of data.sessions) if (s.turns.length) for (const id of s.paperIds) {
    if ((last.get(id) ?? "") < s.updatedAt) last.set(id, s.updatedAt);
  }
  const level = (id: string) => data.depths[id] ?? "reference";
  const studied = eligible.filter(p => level(p.id) !== "reference");
  // If only one paper has been studied, synthesis still needs a second paper.
  const min = mode === "synthesis" ? 2 : 1;
  const candidates = pool || studied.length < min ? eligible : studied;
  const byNeed = (a: typeof papers[number], b: typeof papers[number]) =>
    Number(level(a.id) === "reference") - Number(level(b.id) === "reference") ||
    Number(recentMisses.has(b.id)) - Number(recentMisses.has(a.id)) ||
    (last.get(a.id) ?? "").localeCompare(last.get(b.id) ?? "") ||
    Number(level(b.id) === "master") - Number(level(a.id) === "master") ||
    a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  const [first, ...others] = candidates.sort(byNeed);
  if (!first) return [];
  if (mode === "synthesis" && !pool) {
    const linked = new Set(data.concepts.filter(c => c.paperIds.includes(first.id)).flatMap(c => c.paperIds));
    const topics = new Set(first.topics.map(t => t.toLowerCase()));
    const overlap = (p: typeof first) => linked.has(p.id) ? 2 : Number(p.topics.some(t => topics.has(t.toLowerCase())));
    others.sort((a, b) => overlap(b) - overlap(a) || byNeed(a, b));
  }
  return [first, ...others].slice(0, count).map(p => p.id);
}
