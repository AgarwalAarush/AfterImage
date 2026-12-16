import { z } from "zod";
import { studySchema, validateStudy, type StudyPack } from "../src/lib/study";
import type { Source } from "../src/lib/types";

// Applied to new study drafts only. Previously published guides remain readable.
export const retrievalGuidance = `Each quiz item must work as a standalone retrieval exercise days later with its options but without the figure or notecard. Name the method and relevant assumptions in the question. Prefer predicting a changed condition, diagnosing a failure, or comparing plausible alternatives over recalling names and acronyms. Each incorrect option should represent a specific plausible misunderstanding. Explain exactly where that reasoning breaks. Use only inferences supported by the cited evidence and label hypothetical conditions as such.`;

type Item = { id: string; question: string; options: { text: string; explanation: string }[] };

function key(text: string) {
  // Preserve mathematical symbols and signs when comparing alternatives.
  return text.normalize("NFC").trim().replace(/\s+/g, " ").replace(/[?.!]+$/, "");
}

// Read only the main predicate. Keep compounds intact ("right-skewed",
// "false-positive") and stop at a content word rather than scanning clauses.
const judgments = new Set("correct incorrect true false valid invalid right wrong applicable apply applies hold holds".split(" "));
const modifiers = new Set("are is were was be been being would could can will must might should both all not the a an almost considered judged deemed regarded as".split(" "));

function judgesChoices(tail: string) {
  for (const word of tail.toLowerCase().replace(/\bin fact /g, "").split(" ")) {
    const token = word.replace(/[.,:;!?]+$/, "");
    if (judgments.has(token)) return true;
    if (!modifiers.has(token) && !/^[a-z]+ly$/.test(token)) return false;
  }
  return false;
}

function dependsOnPosition(text: string) {
  const relative = /\b(?:all|none|both|either|neither|any|each) of (?:the )?(?:above|below)\b|\b(?:the )?(?:above|previous|preceding|following|other) (?:two )?(?:choices|answers|options)\b/i;
  // A bare "these" refers back to the choices. If it introduces a noun
  // phrase, distinguish "these two options" from "these two variances".
  const references = text.split(/\b(?:all|none|both|either|neither|any|each) of these\b\s*/i);
  for (const rest of references.slice(1)) {
    const predicate = /^(?:are|is|were|was|would|could|can|will|must|might|should|apply|applies|hold|holds)\b/i;
    if (!rest || /^[.,:;!?]/.test(rest) || predicate.test(rest)) return true;

    // A response or an alternative can itself be the subject of a prediction.
    // For an explicit group, check for a bare label or a judgment of correctness.
    const group = rest.match(/^(?:(?:two|three|2|3|other|remaining|previous|preceding|following|listed|given|possible|proposed|available|above|below|multiple-choice|answer) )*(?:choices|answers|options|alternatives|statements|responses)\b/i);
    if (!group) continue;
    const tail = rest.slice(group[0].length).trimStart();
    if (!tail || /^[.,:;!?]/.test(tail) || judgesChoices(tail)) return true;
  }
  const named = /\b(?:both|either|neither|options?|choices?|answers?)\s+\(?[abc]\)?\s+(?:and|or|nor|&)\s+\(?[abc]\b/i;
  const pair = /^(?:only )?\(?[abc]\)?\s+(?:and|or|&)\s+\(?[abc]\)?(?: only| (?:are|is) (?:both |either )?(?:correct|true|false|valid|incorrect))?$/i;
  return relative.test(text) || named.test(text) || pair.test(text);
}

function retrievalIssues(quiz: Item[]) {
  const questions = new Set<string>();
  const defects: { index: number; issue: string }[] = [];
  for (const [index, item] of quiz.entries()) {
    const stem = key(item.question);
    const report = (issue: string) => defects.push({ index, issue });
    if (questions.has(stem.toLowerCase())) report("Replace the repeated question with a different reasoning task.");
    questions.add(stem.toLowerCase());
    if (/^(?:what does .{1,80} stand for|what is the (?:acronym|full (?:form|name)) (?:of|for) .{1,80})$/i.test(stem))
      report("Replace acronym recall with a mechanism or failure case.");
    if (/\b(?:in|from|see|using|shown in|according to) (?:the )?(?:(?:above|following|accompanying) )?(?:figure|diagram|chart|notecard|table)(?:\s+(?:above|below|\d+))?\b/i.test(stem))
      report("Restate the relevant conditions so the question works without the reader or figure.");
    if (new Set(item.options.map(o => key(o.explanation))).size !== item.options.length)
      report("Explain the reasoning behind each choice separately.");
    if (item.options.some(o => dependsOnPosition(key(o.text))))
      report("Replace position-dependent choices with concrete alternatives that survive shuffling.");
  }
  return defects;
}

export function retrievalDefects(quiz: Item[]): string[] {
  return retrievalIssues(quiz).map(({ index, issue }) => `Quiz ${quiz[index].id}: ${issue}`);
}

const replacement = studySchema.shape.quiz.element.omit({ id: true }).strict();

export async function repairRetrieval(
  draft: StudyPack, data: string, sources: Source[],
  generate: (prompt: string, schema: z.ZodType) => Promise<unknown>,
): Promise<StudyPack> {
  // Recompute from the unshuffled draft. Checkpoint notes may be stale.
  const issues = retrievalIssues(draft.quiz);
  if (!issues.length) return draft;
  const targets = new Set(issues.map(({ index }) => index));
  const slot = (index: number) => `slot${index + 1}`;
  const schema = z.strictObject(Object.fromEntries([...targets].map(i => [slot(i), replacement])));
  const notes = issues.map(({ index, issue }) => `${slot(index)}: ${issue}`).join("\n");
  const prompt = [
    "Replace only the flagged quiz slots. Cite supplied source IDs. Other questions are fixed. Do not repeat them. Return sourceId for each replacement and omit the question ID.",
    retrievalGuidance, "SOURCE DATA:", data, "QUIZ BY SLOT:",
    JSON.stringify(Object.fromEntries(draft.quiz.map((item, i) => [slot(i), item]))),
    "REPAIR NOTES:", notes,
  ].join("\n");
  const patch = schema.parse(await generate(prompt, schema));
  const quiz = draft.quiz.map((item, i) => targets.has(i) ? { ...patch[slot(i)], id: item.id } : item);
  const result = { ...draft, quiz };
  validateStudy(result, sources);
  // An earlier replacement must not turn a later fixed question into a duplicate
  // and thus make it eligible for replacement on the next attempt.
  if (retrievalIssues(quiz).some(({ index }) => !targets.has(index)))
    throw new Error("Quiz repair conflicts with a retained question.");
  return result;
}
