import assert from "node:assert/strict";
import { test } from "node:test";
import { retrievalDefects } from "../worker/retrieval";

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
    "Both of these variances halve.", "Each of these two gradients vanishes.",
    "None of these estimates is unbiased.", "Both of these two models produce answers.",
    "Both of these responses decay exponentially.", "Both of these responses are correlated.",
    "Both of these alternatives require more memory.", "Both of these responses would be delayed.",
    "Both of these responses shift to the right.", "Both of these responses decay exponentially when the assumptions hold.",
    "Both of these responses are shifted to the right.", "Both of these alternatives fail when the premise is false.",
    "Both of these answer distributions shift.", "Both of these proposed estimators are consistent.",
  ]) assert.deepEqual(check(text), [], text);
  for (const text of [
    "Both of these.", "All of these", "None of these options", "Either of these is true.",
    "Both of these are correct.", "Both of these two options are correct.",
    "None of these answer choices is correct.", "All of these three possible answers.",
    "Both of these responses are correct.", "Both of these alternatives would be equally valid.",
    "None of these choices is the correct answer.", "Both of these two options are technically correct.",
    "Neither of these would apply.", "Each of these listed choices is valid.",
  ]) assert.match(check(text)[0], /position-dependent/, text);
});
