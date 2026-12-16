import { strict as assert } from "node:assert";
import test from "node:test";
import { emptyLearning, newCard } from "../src/lib/learning";
import { practiceSelection } from "../src/lib/practice-selection";

const papers = ["A", "B", "C", "D", "E"].map(id => ({ id, title: id, topics: [id === "D" ? "a" : id] }));

test("synthesis suggests related papers across the library, including a second paper for a single deep read", () => {
  const data = emptyLearning();
  data.depths.A = "master";
  data.concepts.push({ id: "c", name: "C", paperIds: ["A", "E"], relatedIds: [], explanation: "", math: "", strengths: "", limitations: "", questions: "" });
  assert.deepEqual(practiceSelection(papers, data, {mode: "synthesis"}), ["A", "E", "D", "B"]);
  assert.deepEqual(practiceSelection(papers, data, {mode: "synthesis", paperIds: ["B","E","removed"]}), ["B","E"]);
  assert.deepEqual(practiceSelection(papers, data, {mode: "interview", paperIds: []}), []);
});

test("recent difficult cards guide interviews without permanently displacing less practised papers", () => {
  const data = emptyLearning(), now = Date.now();
  data.depths = {A:"understand", B:"master", C:"understand"};
  data.cards = [{...newCard({id:"q", paperId:"C", question:"Why?", answer:"Answer", conceptIds:[]}, now),
    lastReviewedAt: new Date(now).toISOString(), lastGrade:"again"}];
  assert.deepEqual(practiceSelection(papers, data, {mode:"interview"}, now), ["C","B"]);
  assert.deepEqual(practiceSelection(papers, data, {mode:"interview"}, now + 91*86400000), ["B","A"]);
  assert.deepEqual(practiceSelection(papers, data, {mode:"implementation"}, now), ["C"]);
  assert.deepEqual(papers.map(p=>p.id), ["A","B","C","D","E"]);
});
