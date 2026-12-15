// Private practice records are separate from reviewed paper material and library polling.
export type Depth = "reference" | "understand" | "master";
export type Grade = "again" | "hard" | "good" | "easy";
export type Concept = {
  id: string;
  name: string;
  explanation: string;
  math: string;
  strengths: string;
  limitations: string;
  questions: string;
  paperIds: string[];
  relatedIds: string[];
};
export type LearningCard = {
  id: string;
  paperId: string;
  conceptIds: string[];
  question: string;
  answer: string;
  sourceId?: string;
  dueAt: string;
  lastReviewedAt?: string;
  lastGrade?: Grade;
  stage: number;
};
export type LearningMode = "recall" | "interview" | "synthesis" | "implementation";
export type LearningSession = {
  id: string;
  mode: LearningMode;
  paperIds: string[];
  turns: { input: string; answer: string }[];
  conversationId?: string;
  focus?: string;
  pending?: { id: string; input: string; generateCards: boolean };
  suggestions?: CardInput[];
  completedAt?: string;
  updatedAt: string;
};
export type LearningData = {
  revision: number;
  depths: Record<string, Depth>;
  cards: LearningCard[];
  concepts: Concept[];
  sessions: LearningSession[];
};
export type CardInput = Omit<LearningCard, "stage" | "dueAt" | "lastReviewedAt" | "lastGrade">;
export type LearningAction =
  | { type: "depth"; paperId: string; depth: Depth }
  | { type: "concept"; concept: Concept }
  | { type: "deleteConcept"; id: string }
  | { type: "cards"; cards: CardInput[] }
  | { type: "deleteCard"; id: string }
  | { type: "grade"; id: string; grade: Grade }
  | { type: "session"; session: LearningSession }
  | { type: "deleteSession"; id: string };

export function emptyLearning(): LearningData {
  return { revision: 0, depths: {}, cards: [], concepts: [], sessions: [] };
}

const DAY = 86_400_000;
const milestones = [1, 3, 7, 14, 30, 60, 120];

export function dueCards(data: LearningData, now = Date.now()) {
  return data.cards.filter(card => Date.parse(card.dueAt) <= now)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.stage - b.stage || a.id.localeCompare(b.id));
}

export function newCard(input: CardInput, now: number): LearningCard {
  return { ...input, stage: 0, dueAt: new Date(now + DAY).toISOString() };
}

// Stages index cumulative target days. Schedule from actual retrieval to avoid
// bunching overdue reviews together. Relearn a lapse before resuming day one.
export function gradedCard(card: LearningCard, grade: Grade, now: number): LearningCard {
  const last = milestones.length - 1;
  const stage = grade === "again" ? -1 : Math.min(last, Math.max(0,
    card.stage + (grade === "easy" ? 2 : grade === "good" ? 1 : 0)));
  const gap = milestones[stage] - (milestones[card.stage] ?? 0);
  const delay = grade === "again" ? 10 * 60_000
    : grade === "hard" ? DAY * Math.max(1, Math.floor((milestones[stage] - (milestones[stage - 1] ?? 0)) / 2))
    : DAY * (gap || (grade === "easy" ? 120 : 60));
  return { ...card, stage, lastGrade: grade, dueAt: new Date(now + delay).toISOString(), lastReviewedAt: new Date(now).toISOString() };
}

// A scheduling heuristic, not a measured probability. Unknown cards have no history.
export function retention(card: LearningCard, now = Date.now()): number {
  if (!card.lastReviewedAt || card.stage < 0) return 0;
  const last = Date.parse(card.lastReviewedAt);
  return 0.85 ** (Math.max(0, now - last) / Math.max(1, Date.parse(card.dueAt) - last));
}

export type PracticeRecord =
  | { kind: "depth"; value: { paperId: string; depth: Depth } }
  | { kind: "card"; value: LearningCard }
  | { kind: "concept"; value: Concept }
  | { kind: "session"; value: LearningSession };
export type PracticePage = { revision: number; items: PracticeRecord[]; cursor?: number; removed?: {kind: PracticeRecord["kind"]; id: string} };

export function mergePractice(data: LearningData, page: PracticePage): LearningData {
  const depths = { ...data.depths };
  const cards = new Map(data.cards.map(c => [c.id, c]));
  const concepts = new Map(data.concepts.map(c => [c.id, c]));
  const sessions = new Map(data.sessions.map(s => [s.id, s]));
  for (const item of page.items) {
    switch (item.kind) {
      case "depth": depths[item.value.paperId] = item.value.depth; break;
      case "card": cards.set(item.value.id, item.value); break;
      case "concept": concepts.set(item.value.id, item.value); break;
      case "session": sessions.set(item.value.id, item.value); break;
    }
  }
  const removed = page.removed;
  if (removed?.kind === "card") cards.delete(removed.id);
  if (removed?.kind === "session") sessions.delete(removed.id);
  if (removed?.kind === "concept") {
    concepts.delete(removed.id);
    for (const c of concepts.values()) if (c.relatedIds.includes(removed.id))
      concepts.set(c.id, { ...c, relatedIds: c.relatedIds.filter(id => id !== removed.id) });
    for (const c of cards.values()) if (c.conceptIds.includes(removed.id))
      cards.set(c.id, { ...c, conceptIds: c.conceptIds.filter(id => id !== removed.id) });
  }
  return { revision: page.revision, depths, cards: [...cards.values()], concepts: [...concepts.values()],
    sessions: [...sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
}

// An accepted model request is recoverable by GET after navigation. Never
// recreate it just because the browser lost its polling connection.
export function awaitingTutor(session: LearningSession, conversationId: string, id: string,
  input: string, generateCards: boolean, focus?: string): LearningSession {
  return { ...session, conversationId, focus, pending: { id, input, generateCards } };
}

export function withTutorReply(session: LearningSession, input: string, answer: string,
  suggestions: CardInput[], now = Date.now()): LearningSession {
  const { pending: _pending, ...saved } = session;
  return { ...saved, turns: [...saved.turns, { input, answer }], updatedAt: new Date(now).toISOString(),
    suggestions: suggestions.slice(0, 7) };
}
