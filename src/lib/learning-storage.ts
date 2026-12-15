import { randomUUID } from "node:crypto";
import type { StudyPack } from "./study";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { gradedCard, newCard, type LearningAction, type LearningCard, type PracticePage, type PracticeRecord } from "./learning";
import { macserverRequest } from "./macserver-client";
import { localPracticeDatabase } from "./store";

const id = z.string().uuid();
const paperId = z.string().min(1).max(160).regex(/^[a-zA-Z0-9./-]+$/);
const unique = (values: string[]) => values.length === new Set(values).size;
const links = z.array(id).max(100).refine(unique);
const notes = z.string().max(24000);
const card = z.strictObject({
  id, paperId, conceptIds: links, sourceId: z.string().min(1).max(160).optional(),
  question: z.string().trim().min(1).max(3000), answer: z.string().trim().min(1).max(12000),
});
const action = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("depth"), paperId, depth: z.enum(["reference", "understand", "master"]) }),
  z.strictObject({ type: z.literal("concept"), concept: z.strictObject({
    id, name: z.string().trim().min(1).max(200), explanation: notes, math: notes, strengths: notes,
    limitations: notes, questions: notes, paperIds: z.array(paperId).max(200).refine(unique), relatedIds: links,
  }) }),
  z.strictObject({ type: z.literal("cards"), cards: z.array(card).min(1).max(7).refine(items => unique(items.map(c => c.id))) }),
  z.strictObject({ type: z.literal("grade"), id, grade: z.enum(["again", "hard", "good", "easy"]) }),
  z.strictObject({ type: z.literal("session"), session: z.strictObject({
    id, mode: z.enum(["recall", "interview", "synthesis", "implementation"]),
    paperIds: z.array(paperId).min(1).max(12).refine(unique),
    turns: z.array(z.strictObject({input: z.string().max(10000), answer: z.string().max(32000)})).max(100),
    focus: z.string().max(1000).optional(),
    pending: z.strictObject({id, input: z.string().max(10000), generateCards: z.boolean()}).optional(),
    suggestions: z.array(card).max(7).optional(),
    conversationId: id.optional(), updatedAt: z.iso.datetime(), completedAt: z.iso.datetime().optional(),
  }) }),
  z.strictObject({ type: z.literal("deleteConcept"), id }),
  z.strictObject({ type: z.literal("deleteCard"), id }),
  z.strictObject({ type: z.literal("deleteSession"), id }),
]);
const revision = z.number().int().nonnegative();
export const learningOperation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("page"), cursor: revision.optional(), revision: revision.optional() }),
  z.strictObject({ op: z.literal("summary") }),
  z.strictObject({ op: z.literal("misses"), paperId, misses: z.array(z.strictObject({
    question: z.string().max(300), choice: z.string().max(300),
  })).min(1).max(4) }),
  z.strictObject({ op: z.literal("save"), revision, action }),
]);
export type LearningOperation = z.infer<typeof learningOperation>;
type Result = PracticePage | { due: number } | { error: string; status: 400 | 409 };
class InvalidChange extends Error {}
const conflict = {error: "Practice changed in another tab. Reload to see the latest version.", status: 409} as const;
const pageBudget = 1_000_000;

export class LearningDatabase {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS practice_version (id INTEGER PRIMARY KEY CHECK (id=1), revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO practice_version VALUES (1,0);
      CREATE TABLE IF NOT EXISTS practice_items (
        kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(kind,id)
      );
      CREATE INDEX IF NOT EXISTS practice_due ON practice_items(json_extract(data,'$.dueAt')) WHERE kind='card';
    `);
  }

  execute(input: LearningOperation, now = Date.now()): Result {
    const op = learningOperation.parse(input);
    const at = new Date(now).toISOString();
    if (op.op === "summary") {
      const row = this.db.prepare("SELECT COUNT(*) AS due FROM practice_items WHERE kind='card' AND json_extract(data,'$.dueAt')<=?").get(at)!;
      return { due: Number(row.due) };
    }
    this.db.exec(op.op === "page" ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      const version = Number(this.db.prepare("SELECT revision FROM practice_version WHERE id=1").get()!.revision);
      if (("revision" in op && op.revision !== undefined && op.revision !== version) || (op.op === "page" && op.cursor && op.revision === undefined)) {
        this.db.exec("ROLLBACK");
        return conflict;
      }
      const page: PracticePage = { revision: version, items: [] };
      if (op.op === "page") {
        let bytes = 0, cursor = op.cursor ?? 0;
        for (const row of this.db.prepare("SELECT rowid,kind,data FROM practice_items WHERE rowid>? ORDER BY rowid").iterate(cursor)) {
          bytes += Buffer.byteLength(String(row.data)) + 64;
          if (bytes > pageBudget && page.items.length) { page.cursor = cursor; break; }
          page.items.push({ kind: row.kind, value: JSON.parse(String(row.data)) } as PracticeRecord);
          cursor = Number(row.rowid);
        }
      } else if (op.op === "misses") {
        // Append only. Resolve the reviewed quiz and correct answer on the storage host.
        const row = this.db.prepare(`SELECT json_extract(p.value, '$.study.quiz') AS quiz
          FROM state, json_each(state.data, '$.papers') p WHERE state.id=1 AND json_extract(p.value,'$.id')=?`).get(op.paperId);
        const quiz: StudyPack["quiz"] = row?.quiz ? JSON.parse(String(row.quiz)) : [];
        for (const miss of op.misses) {
          const q = quiz.find(item => item.question === miss.question);
          const wrong = q?.options.findIndex(option => option.text === miss.choice) ?? -1;
          if (!q || wrong < 0 || q.answer === wrong) throw new InvalidChange("The quiz has changed. Reopen the paper.");
          const question = [q.question, ...q.options.map(o => "- " + o.text), "Explain your reasoning."].join("\n\n");
          const correct = q.options[q.answer];
          const answer = [correct.text, correct.explanation, "Why the previous choice missed the mark", q.options[wrong].explanation].join("\n\n");
          if (this.db.prepare(`SELECT 1 FROM practice_items WHERE kind='card' AND json_extract(data,'$.paperId')=?
              AND json_extract(data,'$.question')=?`).get(op.paperId, question)) continue;
          this.apply({type: "cards", cards: [{id: randomUUID(), paperId: op.paperId, conceptIds: [], sourceId: q.sourceId, question, answer}]}, page, now);
        }
        if (page.items.length) this.db.prepare("UPDATE practice_version SET revision=? WHERE id=1").run(++page.revision);
      } else {
        if (Buffer.byteLength(JSON.stringify(op.action)) > pageBudget) throw new InvalidChange("This entry is too long. Start a new session.");
        this.apply(op.action, page, now);
        this.db.prepare("UPDATE practice_version SET revision=? WHERE id=1").run(++page.revision);
      }
      this.db.exec("COMMIT");
      return page;
    } catch (e) {
      this.db.exec("ROLLBACK");
      if (e instanceof InvalidChange) return {status: 400, error: e.message};
      throw e;
    }
  }

  private apply(change: LearningAction, page: PracticePage, now: number) {
    const db = this.db;
    const put = (item: PracticeRecord) => {
      const key = item.kind === "depth" ? item.value.paperId : item.value.id;
      db.prepare("INSERT INTO practice_items(kind,id,data) VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data")
        .run(item.kind, key, JSON.stringify(item.value));
      page.items.push(item);
    };
    const checkConcepts = (ids: string[]) => {
      for (const key of ids) if (!db.prepare("SELECT 1 FROM practice_items WHERE kind='concept' AND id=?").get(key))
        throw new InvalidChange("A linked concept no longer exists.");
    };
    // Read just the referenced paper and source identities within this transaction.
    const checkPapers = (ids: string[], sourceId?: string) => {
      if (!ids.length) return;
      const matches = db.prepare(`SELECT count(*) AS n FROM state s, json_each(s.data,'$.papers') p
        WHERE s.id=1 AND json_extract(p.value,'$.id') IN (SELECT value FROM json_each(?))
        AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(p.value,'$.sources') a WHERE json_extract(a.value,'$.id')=?))`)
        .get(JSON.stringify(ids), sourceId ?? null, sourceId ?? null)!;
      if (Number(matches.n) !== ids.length) throw new InvalidChange("A selected paper or source is no longer available.");
    };
    const getCard = (key: string): LearningCard | undefined => {
      const row = db.prepare("SELECT data FROM practice_items WHERE kind='card' AND id=?").get(key);
      return row && JSON.parse(String(row.data));
    };
    switch (change.type) {
      case "depth":
        checkPapers([change.paperId]);
        put({kind: "depth", value: {paperId: change.paperId, depth: change.depth}});
        break;
      case "concept": {
        const c = change.concept;
        if (c.relatedIds.includes(c.id)) throw new InvalidChange("Choose a different concept to link.");
        if (db.prepare("SELECT 1 FROM practice_items WHERE kind='concept' AND id<>? AND json_extract(data,'$.name')=? COLLATE NOCASE").get(c.id, c.name))
          throw new InvalidChange("A concept with that name already exists.");
        checkPapers(c.paperIds);
        checkConcepts(c.relatedIds);
        put({kind: "concept", value: c});
        break;
      }
      case "cards":
        for (const c of change.cards) {
          checkPapers([c.paperId], c.sourceId);
          checkConcepts(c.conceptIds);
          const old = getCard(c.id);
          if (old && old.paperId !== c.paperId) throw new InvalidChange("This card belongs to another paper.");
          if (db.prepare(`SELECT 1 FROM practice_items WHERE kind='card' AND id<>?
            AND json_extract(data,'$.paperId')=? AND json_extract(data,'$.question')=? COLLATE NOCASE`).get(c.id, c.paperId, c.question))
            throw new InvalidChange("This paper already has that question.");
          put({kind: "card", value: old ? {...old, ...c, sourceId: c.sourceId} : newCard(c, now)});
        }
        break;
      case "grade": {
        const existing = getCard(change.id);
        if (!existing || Date.parse(existing.dueAt) > now) throw new InvalidChange("This card is no longer due.");
        put({kind: "card", value: gradedCard(existing, change.grade, now)});
        break;
      }
      case "session":
        checkPapers(change.session.paperIds);
        put({kind: "session", value: {...change.session, updatedAt: new Date(now).toISOString()}});
        break;
      case "deleteCard":
      case "deleteSession":
      case "deleteConcept": {
        const kind = change.type === "deleteCard" ? "card" : change.type === "deleteSession" ? "session" : "concept";
        if (!db.prepare("DELETE FROM practice_items WHERE kind=? AND id=?").run(kind, change.id).changes)
          throw new InvalidChange("This item no longer exists.");
        page.removed = { kind, id: change.id };
        if (kind === "concept") {
          for (const [target, key] of [["concept", "relatedIds"], ["card", "conceptIds"]]) {
            db.prepare(`UPDATE practice_items SET data=json_set(data,'$.${key}',
              (SELECT json_group_array(value) FROM json_each(data,'$.${key}') WHERE value<>?))
              WHERE kind=? AND EXISTS(SELECT 1 FROM json_each(data,'$.${key}') WHERE value=?)`).run(change.id, target, change.id);
          }
        }
        break;
      }
    }
  }
}

let local: LearningDatabase | undefined;
export function localLearning(input: LearningOperation) {
  local ??= new LearningDatabase(localPracticeDatabase());
  return local.execute(input);
}
export async function learningStore(input: LearningOperation): Promise<Result> {
  const operation = learningOperation.parse(input);
  return process.env.AFTERIMAGE_STORAGE === "macserver"
    ? macserverRequest<Result>({action: "learning", operation})
    : localLearning(operation);
}
