// Applied to new study drafts only. Previously published guides remain readable.
export const retrievalGuidance = `Each quiz item must work as a standalone retrieval exercise days later with its options but without the figure or notecard. Name the method and relevant assumptions in the question. Prefer predicting a changed condition, diagnosing a failure, or comparing plausible alternatives over recalling names and acronyms. Each incorrect option should represent a specific plausible misunderstanding. Explain exactly where that reasoning breaks. Use only inferences supported by the cited evidence and label hypothetical conditions as such.`;

type Item = { id: string; question: string; options: { text: string; explanation: string }[] };

function key(text: string) {
  // Preserve mathematical symbols and signs when comparing alternatives.
  return text.normalize("NFC").trim().replace(/\s+/g, " ").replace(/[?.!]+$/, "");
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
    // Match a judgment as the main predicate. A directional "right" or
    // subordinate "when the assumptions hold" doesn't judge the choices.
    const judgment = /^(?:(?:are|is|were|was|be|would|could|can|will|must|might|should|both|all|not|the|a|an|in fact|almost|[a-z]+ly) )*(?:correct|incorrect|true|false|valid|invalid|right|wrong|applicable|apply|applies|hold|holds)\b/i;
    if (!tail || /^[.,:;!?]/.test(tail) || judgment.test(tail)) return true;
  }
  const named = /\b(?:both|either|neither|options?|choices?|answers?)\s+\(?[abc]\)?\s+(?:and|or|nor|&)\s+\(?[abc]\b/i;
  const pair = /^(?:only )?\(?[abc]\)?\s+(?:and|or|&)\s+\(?[abc]\)?(?: only| (?:are|is) (?:both |either )?(?:correct|true|false|valid|incorrect))?$/i;
  return relative.test(text) || named.test(text) || pair.test(text);
}

export function retrievalDefects(quiz: Item[]): string[] {
  const questions = new Set<string>();
  const defects: string[] = [];
  for (const item of quiz) {
    const stem = key(item.question);
    const report = (issue: string) => defects.push(`Quiz ${item.id}: ${issue}`);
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
