import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { initialState } from "../src/lib/catalog";
import { dueCards, emptyLearning, gradedCard, mergePractice, newCard, retention, type Concept, type LearningAction, type PracticePage } from "../src/lib/learning";
import { LearningDatabase, learningOperation } from "../src/lib/learning-storage";

const day = 86400000;
const start = Date.parse("2026-01-01T12:00:00Z");
const paperId = "2401.04088";
const card = {id: randomUUID(), paperId, question: "Why is sparse routing cheaper per token?", answer: "Only two experts run for each token.", sourceId: "abstract", conceptIds: []};
const concept = (name: string): Concept => ({id: randomUUID(), name, paperIds: [paperId], relatedIds: [], explanation: "", math: "", strengths: "", limitations: "", questions: ""});

function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE state (id INTEGER PRIMARY KEY, data TEXT)");
  sql.prepare("INSERT INTO state VALUES(1,?)").run(JSON.stringify(initialState()));
  const store = new LearningDatabase(sql);
  let data = emptyLearning();
  const save = (action: LearningAction, now = start) => {
    const result = store.execute({op: "save", revision: data.revision, action}, now);
    assert.ok("items" in result, JSON.stringify(result));
    data = mergePractice(data, result);
    return data;
  };
  return {store, sql, save};
}

test("good recalls land on cumulative days, then maintain a 60-day interval", () => {
  let current = newCard(card, start);
  for (const offset of [1, 3, 7, 14, 30, 60, 120, 180]) {
    const now = start + offset * day;
    assert.equal(Date.parse(current.dueAt), now);
    assert.equal(dueCards({...emptyLearning(), cards: [current]}, now - 1).length, 0);
    current = gradedCard(current, "good", now);
    assert.equal(retention(current, now), 1);
    assert.equal(retention(current, Date.parse(current.dueAt)), 0.85);
  }
});

test("lapses, difficult and easy recalls adjust the next review relative to actual retrieval", () => {
  const current = newCard(card, start), now = start + 12 * day;
  assert.equal(retention(current, now), 0);
  const lapse = gradedCard(current, "again", now);
  assert.equal(Date.parse(lapse.dueAt), now + 600000);
  assert.equal(retention(lapse, now), 0);
  assert.equal(Date.parse(gradedCard(lapse, "good", now + 600000).dueAt), now + 600000 + day);
  assert.equal(Date.parse(gradedCard(current, "hard", now).dueAt), now + day);
  assert.equal(Date.parse(gradedCard(current, "easy", now).dueAt), now + 6 * day);
});

test("private records survive re-opening, stale writes and early/double grading fail closed", () => {
  const {sql, store, save} = fixture();
  save({type: "depth", paperId, depth: "master"});
  save({type: "cards", cards: [card]});
  const grade = {type: "grade", id: card.id, grade: "good"} as const;
  assert.deepEqual(store.execute({op: "summary"}, start + day), {due: 1});
  assert.equal((store.execute({op: "save", revision: 2, action: grade}, start) as {status: number}).status, 400);
  const reviewed = save(grade, start + day);
  assert.equal((store.execute({op: "save", revision: 2, action: grade}, start + day) as {status: number}).status, 409);
  const after = save({type: "cards", cards: [{...card, answer: "Edited explanation."}]});
  assert.equal(after.cards[0].dueAt, reviewed.cards[0].dueAt);
  assert.equal(after.cards[0].stage, 1);
  assert.deepEqual(mergePractice(emptyLearning(), new LearningDatabase(sql).execute({op: "page"}) as PracticePage), after);
  assert.deepEqual(store.execute({op: "summary"}, start + day), {due: 0});
  assert.equal(sql.prepare("SELECT data FROM state").get()!.data, JSON.stringify(initialState()));
  sql.close();
});

test("concept removal cleans both kinds of links without deleting notes or cards", () => {
  const {sql, store, save} = fixture();
  const a = concept("Routing"), b = concept("Capacity"), c = concept("Tokens");
  save({type: "concept", concept: a});
  save({type: "concept", concept: c});
  save({type: "concept", concept: {...b, relatedIds: [a.id, c.id]}});
  save({type: "cards", cards: [{...card, conceptIds: [a.id, b.id]}]});
  const after = save({type: "deleteConcept", id: a.id});
  assert.deepEqual(after.cards[0].conceptIds, [b.id]);
  assert.deepEqual(after.concepts.find(item => item.id === b.id)!.relatedIds, [c.id]);
  assert.deepEqual(mergePractice(emptyLearning(), store.execute({op: "page"}) as PracticePage), after);
  sql.close();
});

test("bad sources, duplicate questions and dangling links roll back the entire batch", () => {
  const {sql, store} = fixture();
  for (const invalid of [{sourceId: "missing"}, {paperId: "missing"}, {conceptIds: [randomUUID()]}, {question: card.question.toUpperCase()}]) {
    const result = store.execute({op: "save", revision: 0, action: {type: "cards", cards: [card, {...card, id: randomUUID(), ...invalid}]}});
    assert.ok("error" in result);
    assert.deepEqual(store.execute({op: "page"}), {revision: 0, items: []});
  }
  assert.equal(learningOperation.safeParse({op: "save", revision: 0, action: {type: "cards", cards: [{...card, stage: 6}]}}).success, false);
  sql.close();
});

test("history uses bounded pages with a stable revision, and partial updates cannot replace a different revision", () => {
  const {sql, store, save} = fixture();
  for (let n = 0; n < 2; n++) {
    save({type: "session", session: {id: randomUUID(), mode: "interview", paperIds: [paperId], updatedAt: new Date(start).toISOString(),
      turns: Array.from({length: 23}, () => ({input: "My attempt", answer: "a".repeat(24000)}))}});
  }
  const first = store.execute({op: "page"}) as PracticePage;
  assert.ok(first.cursor);
  assert.equal(first.items.length, 1);
  const op = {op: "page", cursor: first.cursor, revision: first.revision} as const;
  const last = store.execute(op) as PracticePage;
  assert.equal(last.cursor, undefined);
  assert.equal(mergePractice(mergePractice(emptyLearning(), first), last).sessions.length, 2);
  save({type: "deleteSession", id: first.items[0].kind === "session" ? first.items[0].value.id : ""});
  assert.ok("error" in store.execute(op));
  sql.close();
});

test("missed quiz choices become reusable cards only on request, with corrections from the stored quiz", () => {
  const {store, sql} = fixture();
  const question = "How many experts process each token in a Mixtral layer?";
  const options = [
    {text: "Two", explanation: "The router chooses a pair for each token."},
    {text: "Eight", explanation: "That is the number available, not active."},
    {text: "One", explanation: "A pair contributes, not just the top expert."},
  ];
  sql.prepare("UPDATE state SET data=json_set(data,'$.papers[0].study',json(?))")
    .run(JSON.stringify({quiz: [{id: "router", question, options, answer: 0, sourceId: "abstract"}]}));
  const misses = {op: "misses" as const, paperId, misses: [{question, choice: "Eight"}]};
  for (const choice of ["Two", "Stale"]) {
    assert.ok("error" in store.execute({...misses, misses: [...misses.misses, {question, choice}]}));
    assert.deepEqual(store.execute({op: "page"}), {revision: 0, items: []});
  }
  const page = store.execute(misses, start) as PracticePage;
  const saved = mergePractice(emptyLearning(), page).cards[0];
  assert.equal(saved.sourceId, "abstract");
  assert.match(saved.answer, /pair for each token/);
  assert.match(saved.answer, /number available/);
  assert.equal(Date.parse(saved.dueAt), start + day);
  assert.deepEqual(store.execute(misses, start + day), {revision: 1, items: []});
  sql.close();
});

test("a pending conversation survives navigation and its reply and proposed cards can be reopened without a second request", async () => {
  const {awaitingTutor, withTutorReply} = await import("../src/lib/learning");
  const {store, sql, save} = fixture();
  const session = awaitingTutor({id: randomUUID(), paperIds:[paperId], mode:"recall", turns:[], updatedAt:new Date(start).toISOString()},
    randomUUID(), randomUUID(), "What I remember", true, "Computational cost");
  save({type:"session",session});
  const read = () => mergePractice(emptyLearning(), store.execute({op:"page"}) as PracticePage).sessions[0];
  const restored = read();
  assert.deepEqual(restored.pending, session.pending);
  assert.equal(restored.conversationId, session.conversationId);
  const done = withTutorReply(restored, restored.pending!.input, "Check the active experts.", [card], start+30_000);
  save({type:"session",session:done},start+30_000);
  assert.equal(read().pending, undefined);
  assert.equal(read().turns.length, 1);
  assert.deepEqual(read().suggestions,[card]);
  assert.equal(read().focus,"Computational cost");
  sql.close();
});

test("practice links only open canonical paper destinations and ignore literal code", async () => {
  const {paperLinks} = await import("../src/lib/practice-links");
  const href = "https://arxiv.org/html/2401.04088v1#S2";
  const link = "[Mixtral · Mechanism](<" + href + ">)";
  assert.deepEqual(paperLinks(link + " " + link), [{href,label:"Mixtral · Mechanism"}]);
  for (const item of [link.replace(".org/",".org.example/"), link.replace("html","login"), link.replace("#S2","?redirect"),
    "`"+link+"`", "```md\n"+link+"\n```", "[Link](javascript:void)"]) assert.deepEqual(paperLinks(item), []);
});
