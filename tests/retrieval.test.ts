import assert from "node:assert/strict";
import { test } from "node:test";
import { arrangeQuiz, type StudyPack } from "../src/lib/study";
import { outputSchema } from "../worker/output-schema";
import { repairRetrieval, retrievalDefects } from "../worker/retrieval";

const item = {
  id: "baseline", question: "If all rewards are identical, what happens to centered rewards?",
  options: ["-1", "0", "+1"].map(text => ({text, explanation: `Reasoning for choice ${text}.`})),
};

test("allow standalone counterfactuals and keep mathematical alternatives distinct", () => {
  assert.deepEqual(retrievalDefects([item]), []);
});

test("flag duplicate, trivia, context-dependent, and shuffle-dependent quiz drafts", () => {
  for (const question of ["What does GRPO stand for?", "In the figure above, which model wins?", "According to Table 3, which ablation loses?"])
    assert.match(retrievalDefects([{ ...item, question }])[0], /Quiz baseline:/);
  assert.match(retrievalDefects([item, {...item, id:"other", question:item.question.toUpperCase()}])[0], /Quiz other: Replace the repeated/);
  const options = item.options.map(o => ({...o, explanation:"Identical reasoning for all choices."}));
  options[0].text = "None of the above.";
  assert.equal(retrievalDefects([{...item, options}]).length, 2);
});

test("combinations of option letters cannot depend on their original positions", () => {
  for (const text of ["Both A and B", "B and C only", "Neither A nor C", "Options A and B.", "Both of the above", "A and B are both correct", "Neither of the above.", "A and C are true", "The other two options"]) {
    const options = [...item.options.slice(0, 2), { text, explanation: "A separate choice." }];
    assert.match(retrievalDefects([{...item,options}])[0], /position-dependent/);
  }
});

test("distinguish technical variables from references to answer positions", () => {
  const options = [{text:"A and B are independent estimates.", explanation:"These estimates use separate samples."}, ...item.options.slice(1)];
  assert.deepEqual(retrievalDefects([{...item,options}]), []);
});

test("distinguish references to these options from technical noun phrases", () => {
  const check = (text: string) => retrievalDefects([{
    ...item, options: [...item.options.slice(0, 2), { text, explanation: "A separate choice." }],
  }]);
  for (const text of [
    "Both of these responses are right-skewed.", "Both of these responses are right–censored.",
    "Both of these alternatives are false-positive controls.", "Both of these responses are true-to-scale.",
    "Both of these variances halve.", "Each of these two gradients vanishes.",
    "None of these estimates is unbiased.", "Both of these two models produce answers.",
    "Both of these responses decay exponentially.", "Both of these responses are correlated.",
    "Both of these alternatives require more memory.", "Both of these responses would be delayed.",
    "Both of these responses shift to the right.", "Both of these responses decay exponentially when the assumptions hold.",
    "Both of these responses are shifted to the right.", "Both of these alternatives fail when the premise is false.",
    "Both of these answer distributions shift.", "Both of these proposed estimators are consistent.",
  ]) assert.deepEqual(check(text), [], text);
  for (const text of [
    "None of these choices can be considered correct.", "Neither of these answers is deemed valid.",
    "Both of these alternatives are in fact right.",
    "Both of these.", "All of these", "None of these options", "Either of these is true.",
    "Both of these are correct.", "Both of these two options are correct.",
    "None of these answer choices is correct.", "All of these three possible answers.",
    "Both of these responses are correct.", "Both of these alternatives would be equally valid.",
    "None of these choices is the correct answer.", "Both of these two options are technically correct.",
    "Neither of these would apply.", "Each of these listed choices is valid.",
  ]) assert.match(check(text)[0], /position-dependent/, text);
});

const sources = [{ id: "s1", label: "Method", url: "", excerpt: "Center by subtracting the mean." }];
const good = { ...item, answer: 1, sourceId: "s1" };
const replacement = {
  question: "If a reward is one below the mean, what is its centered value?",
  options: item.options, answer: 0, sourceId: "s1",
};
const draft: StudyPack = {
  figures: [{
    id: "rewards", kind: "bars", title: "Equal rewards", placement: "mechanism", sourceId: "s1",
    caption: "The two rewards are identical before we subtract their shared mean.",
    provenance: "illustrative", unit: "reward",
    series: [{label: "First", value: 1, note: ""}, {label: "Second", value: 1, note: ""}],
  }],
  quiz: [{ ...good, id: "first", question: "What does GRPO stand for?" }, good, { ...good, id: "third" }],
};

test("repair only flagged slots, preserving draft IDs, order, figures and the good question across shuffling", async () => {
  const original = structuredClone(draft);
  const result = await repairRetrieval(draft, "evidence", sources, async (prompt, schema) => {
    assert.match(prompt, /\nSOURCE DATA:\nevidence\nQUIZ BY SLOT:\n/);
    assert.match(prompt, /\nREPAIR NOTES:\nslot1: Replace acronym.*\nslot3: Replace the repeated/);
    const json = outputSchema(schema);
    assert.deepEqual(json.required, ["slot1", "slot3"]);
    assert.equal(json.additionalProperties, false);
    return {
      slot3: { ...replacement, question: "What happens when a reward exceeds the mean by one?", answer: 2 },
      slot1: replacement,
    };
  });
  assert.deepEqual(draft, original);
  assert.equal(result.figures, draft.figures);
  assert.deepEqual(result.quiz.map(q => q.id), ["first", "baseline", "third"]);
  assert.equal(result.quiz[1], good);
  assert.deepEqual(arrangeQuiz(result).quiz[1], arrangeQuiz(original).quiz[1]);
  assert.deepEqual(result.quiz[0], { ...replacement, id: "first" });
  assert.deepEqual(retrievalDefects(result.quiz), []);
  assert.equal(await repairRetrieval(result, "", sources, async () => assert.fail("stale checkpoint")), result);
});

test("reject malformed or conflicting repairs atomically without making a retained slot a new target", async () => {
  const previous = { ...draft, quiz: draft.quiz.slice(0, 2) };
  const original = structuredClone(previous);
  for (const patch of [
    {}, { quiz: previous.quiz }, { slot1: replacement, slot2: replacement },
    { slot1: { ...replacement, id: "baseline" } }, { slot1: { ...replacement, answer: 3 } },
    { slot1: { ...replacement, sourceId: "invented" } },
    { slot1: { ...replacement, question: good.question.toUpperCase() } },
  ]) {
    const retained = await repairRetrieval(previous, "", sources, async () => patch);
    assert.equal(retained, previous);
    assert.ok(retrievalDefects(arrangeQuiz(retained).quiz).length);
    assert.deepEqual(previous, original);
  }
});

test("an invalid repair keeps the checkpoint eligible for the next bounded attempt", async () => {
  const seed = { ...draft, quiz: draft.quiz.slice(0, 2) };
  for (const issue of ["bad source", "duplicate", "invalid model output", "bad JSON", "always invalid"]) {
    let current = seed;
    let calls = 0;
    for (let attempt = 1; attempt < 3; attempt++) {
      current = await repairRetrieval(current, "evidence", sources, async (_, schema) => {
        calls++;
        assert.deepEqual(outputSchema(schema).required, ["slot1"]);
        if (calls === 2 && issue !== "always invalid") return { slot1: replacement };
        if (issue === "invalid model output") return schema.parse({});
        if (issue === "bad JSON") throw new SyntaxError("Truncated response");
        if (issue === "duplicate") return { slot1: { ...replacement, question: good.question } };
        return { slot1: { ...replacement, sourceId: "unknown" } };
      });
      if (!retrievalDefects(arrangeQuiz(current).quiz).length) break;
      assert.equal(current, seed);
    }
    assert.equal(calls, 2);
    assert.equal(current.quiz[1], good);
    assert.equal(current.figures, seed.figures);
    assert.equal(retrievalDefects(current.quiz).length > 0, issue === "always invalid");
  }
  await assert.rejects(repairRetrieval(seed, "", sources, async () => { throw new Error("worker unavailable"); }), /worker unavailable/);
});
