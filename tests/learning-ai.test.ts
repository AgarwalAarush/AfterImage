import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { GET, POST } from "../src/app/api/learning/ai/route";
import { POST as workerPost } from "../src/app/api/assistant/worker/route";
import { AssistantDatabase, type AssistantOperation } from "../src/lib/assistant-storage";
import type { AssistantEvidence } from "../src/lib/assistant-model";
import { verifyBackendRequest } from "../src/lib/backend-auth";
import { initialState } from "../src/lib/catalog";
import {
  learningAiCapability, learningAiRequestSchema, learningReply,
  type LearningAiRequest, type LearningAiResult, type LearningAiSubmission, type LearningContext,
} from "../src/lib/learning-ai";
import { learningEvidence } from "../src/lib/learning-ai-evidence";
import type { Paper } from "../src/lib/types";
import { assistantPrompt } from "../worker/assistant-codex";
import { runAssistantWorker, type WorkerReply } from "../worker/assistant-runtime";

const quote = "The estimator subtracts the mean reward within the sampled group.";
const first = paper("2401.00001", "Group estimators", quote);
const second = paper("2401.00002", "Independent critics", "The independent value function predicts a baseline from the given state.");
const time = Date.parse("2026-12-15T20:00:00Z");

function paper(arxivId: string, title: string, sentence: string): Paper {
  const base = initialState().papers[0];
  return {
    ...base, id: arxivId, arxivId, title,
    abstract: sentence,
    sources: [{
      id: "section-1", label: "Algorithm", url: `https://arxiv.org/html/${arxivId}#S1`,
      excerpt: Array.from({ length: 12 }, () => sentence).join("\n"),
    }],
  };
}

function request(fields: Partial<LearningAiRequest> = {}): LearningAiRequest {
  return { id: randomUUID(), mode: "recall", paperIds: [first.id], input: "I think a learned critic estimates the baseline.", generateCards: false, ...fields };
}

function ordinary(db: AssistantDatabase, paperId: string, question: string, at: number, complete = true) {
  const evidence: AssistantEvidence = {
    title: "Ordinary chat", arxivId: paperId, digest: "a".repeat(64),
    sources: [], material: {}, scope: "abstract",
  };
  const input = { action: "ask" as const, id: randomUUID(), conversationId: randomUUID(), question, selection: "PRIVATE SELECTION", target: { kind: "paper" as const, id: paperId } };
  db.execute({ op: "enqueue", input, evidence }, at);
  const { request } = db.execute({ op: "claim" }, at) as { request: { id: string; leaseToken: string } };
  db.execute({ op: "update", action: complete ? "complete" : "fail", ...request, answer: "PRIVATE ANSWER" }, at + 1);
  return input;
}

const candidates = [
  { question: "What happens to each advantage when all rewards are identical?", answer: "Subtracting the common group mean makes each centered reward zero." },
  { question: "How does a second sample with higher reward change the original advantage?", answer: "It increases the group mean, which reduces the original centered reward." },
  { question: "Why can the algorithm avoid learning a value-function baseline?", answer: "The group mean is computed directly from observed rewards without a value model." },
].map(card => ({ ...card, sourceId: "p1-s2", evidenceQuote: quote }));

function response(cards: unknown) {
  return `The group mean supplies the baseline. [source:p1-s2]\n\n<flashcards>${JSON.stringify(cards)}</flashcards>`;
}

test("learning queue negotiates worker capability and isolates learning prompts, snapshots and replies from ordinary APIs", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    const db = new AssistantDatabase(sql);
    const evidence = await learningEvidence([first]);
    const input = request({ generateCards: true });
    const queued = db.execute({ op: "learningEnqueue", input, evidence }, time) as LearningAiSubmission;
    assert.deepEqual(db.execute({ op: "learningCheck", input }, time), queued);
    assert.deepEqual(db.execute({ op: "learningEnqueue", input, evidence }, time), queued);
    assert.equal((db.execute({ op: "learningCheck", input: { ...input, input: "Different" } }, time) as { status: number }).status, 409);
    assert.deepEqual(db.execute({ op: "claim" }, time), { request: null });
    const another = request({ conversationId: queued.conversationId });
    assert.equal((db.execute({ op: "learningCheck", input: another }, time) as { status: number }).status, 409);
    assert.deepEqual(db.queueReadiness(time), { ready: true });
    assert.equal(db.execute({ op: "get", id: input.id }, time), null);
    assert.equal(db.execute({ op: "turns", conversationId: queued.conversationId }, time), null);
    assert.equal(db.execute({ op: "source", id: input.id, sourceId: "section-1" }, time), null);
    assert.deepEqual(db.execute({ op: "cancel", id: input.id }, time), { cancelled: true });

    const claim = db.execute({ op: "claim", capability: learningAiCapability }, time + 1) as {
      request: { id: string; leaseToken: string }; context: LearningContext;
    };
    assert.deepEqual(Object.keys(claim.request).sort(), ["id", "leaseToken"]);
    assert.equal(claim.context.papers[0].digest, evidence[0].digest);
    assert.deepEqual(db.execute({ op: "update", action: "complete", id: input.id, leaseToken: randomUUID(), answer: "Wrong lease" }, time + 2), { cancelled: true });
    db.execute({ op: "update", action: "update", ...claim.request, answer: response(candidates).slice(0, -13) }, time + 3);
    const partial = db.execute({ op: "learningGet", id: input.id }, time + 3) as LearningAiResult;
    assert.equal(partial.status, "running");
    assert.match(partial.answer, /Group estimators · Algorithm/);
    assert.doesNotMatch(JSON.stringify(partial), /leaseToken|flashcards|evidenceQuote|learned critic/);
    db.execute({ op: "update", action: "complete", ...claim.request, answer: response(candidates) }, time + 4);
    const completed = db.execute({ op: "learningGet", id: input.id }, time + 4) as LearningAiResult;
    assert.equal(completed.status, "complete");
    assert.equal(completed.cards?.length, 3);
    assert.ok(completed.cards?.every(card => card.paperId === first.id && card.sourceId === first.sources[0].id));
    assert.doesNotMatch(JSON.stringify(completed), /evidenceQuote|flashcards|p1-s2/);
    assert.equal((db.execute({ op: "learningCheck", input: request({ conversationId: queued.conversationId, mode: "interview" }) }, time + 5) as { status: number }).status, 409);
  } finally { sql.close(); }
});

test("an interview uses completed ordinary questions across conversations and resumes with cross-paper history", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    const db = new AssistantDatabase(sql);
    const previous = ordinary(db, first.id, "How does the group mean remove the need for a learned critic?", time - 6000);
    ordinary(db, first.id, "What if a group has only one reward?", time - 5000);
    ordinary(db, second.id, "How does a critic's bias affect credit assignment?", time - 4000);
    ordinary(db, second.id, "FAILED QUESTION", time - 3000, false);
    ordinary(db, "2401.99999", "UNSELECTED PAPER", time - 2000);
    assert.equal(db.execute({ op: "learningGet", id: previous.id }, time), null);

    const input = request({ mode: "interview", input: "", paperIds: [first.id, second.id], focus: "Baselines" });
    const evidence = await learningEvidence([first, second]);
    assert.equal((db.execute({ op: "learningCheck", input: { ...input, conversationId: previous.conversationId } }, time) as { status: number }).status, 404);
    const queued = db.execute({ op: "learningEnqueue", input, evidence }, time) as LearningAiSubmission;
    const claim = db.execute({ op: "claim", capability: learningAiCapability }, time) as { request: { id: string; leaseToken: string }; context: LearningContext };
    const prompt = assistantPrompt(claim.context);
    assert.match(prompt.instructions, /one scenario-based question/);
    const payload = JSON.parse(prompt.input);
    assert.deepEqual(payload.sources.map((source: {id: string}) => source.id), ["p1-s1", "p1-s2", "p2-s1", "p2-s2"]);
    assert.deepEqual(payload.earlierQuestions.map(({ question }: { question: string }) => question), [
      "How does a critic's bias affect credit assignment?",
      "What if a group has only one reward?",
      "How does the group mean remove the need for a learned critic?",
    ]);
    assert.doesNotMatch(prompt.input, /PRIVATE|FAILED QUESTION|UNSELECTED PAPER/);
    const opener = "How do the two baselines differ? [source:p1-s1][source:p2-s1]";
    db.execute({ op: "update", action: "complete", ...claim.request, answer: opener }, time + 1);
    const followup = request({ ...input, id: randomUUID(), input: "A critic estimates expected return from state.", conversationId: queued.conversationId });
    assert.deepEqual(db.execute({ op: "learningEnqueue", input: followup, evidence }, time + 2), { id: followup.id, conversationId: queued.conversationId });
    const next = db.execute({ op: "claim", capability: learningAiCapability }, time + 2) as { context: LearningContext };
    const nextPayload = JSON.parse(assistantPrompt(next.context).input);
    assert.equal(nextPayload.input, followup.input);
    assert.equal(nextPayload.history.length, 1);
    assert.match(nextPayload.history[0].answer, /2401\.00001.*2401\.00002/);
    assert.equal(next.context.earlierQuestions.length, 3);
  } finally { sql.close(); }
});

test("flashcard validation preserves critique for malformed, unsourced, mismatched, duplicate, or unrequested cards", async () => {
  const papers = await learningEvidence([first]);
  const valid = { papers, generateCards: true };
  assert.equal(learningReply(response(candidates), valid, true).cards?.length, 3);
  assert.equal(learningReply(response(candidates), { ...valid, generateCards: false }, true).cards, undefined);
  assert.equal(learningReply(response(candidates), valid, false).cards, undefined);
  for (const invalid of [
    candidates.map(card => ({ ...card, sourceId: "p2-s1" })),
    candidates.map(card => ({ ...card, evidenceQuote: "This sentence does not appear in the source." })),
    candidates.map(() => candidates[0]),
    [candidates[0], candidates[1], { ...candidates[2], question: "What does GRPO stand for?" }],
  ]) {
    const result = learningReply(response(invalid), valid, true);
    assert.match(result.answer, /The group mean supplies the baseline/);
    assert.equal(result.cards, undefined);
  }
  for (const footer of ["<flashcards>{broken", "<flashcards", "<flashca"]) {
    assert.match(learningReply(`Usable critique. ${footer}`, valid, true).answer, /^Usable critique\.$/);
  }
  const invalidLink = learningReply("Unknown [source:made-up] [fabricated](https://example.org) [source:p1-s2]", valid, true);
  assert.match(invalidLink.answer, /source unavailable/);
  assert.match(invalidLink.answer, /https:\/\/arxiv.org\/html\/2401\.00001#S1/);
  assert.doesNotMatch(invalidLink.answer, /example.org/);
  const implementation = "Try `layers[i](x)`.\n\n```python\nlayers[i](x)\n```\n\n[source:p1-s2]";
  const rendered = learningReply(implementation, { papers, generateCards: false }, true).answer;
  assert.ok(rendered.startsWith(implementation.slice(0, implementation.lastIndexOf("[source:"))));
});

test("paper evidence filters foreign sources and labels canonical full-text fallback as unsaved", async () => {
  const unprepared = {
    ...first,
    sources: [{ ...first.sources[0], url: second.sources[0].url }, {
      id: "placeholder", label: "Missing page", url: `https://arxiv.org/html/${first.arxivId}`, excerpt: "See pages 1–5 of article.pdf.",
    }],
  };
  const extracted = await learningEvidence([unprepared], async (id, format) => {
    assert.equal(id, first.arxivId);
    assert.equal(format, "html");
    return {
      body: Buffer.from(`<article class="ltx_document"><section class="ltx_section" id="S1"><h2>Methods</h2><p class="ltx_p">${quote.repeat(20)}</p></section></article>`),
      url: `https://arxiv.org/html/${id}`, digest: "",
    };
  });
  assert.equal(extracted[0].scope, "excerpts");
  assert.deepEqual(extracted[0].sources.map(source => [source.id, source.saved]), [["abstract", false], ["section-1", false]]);
  assert.equal(learningReply(response(candidates), { papers: extracted, generateCards: true }, true).cards, undefined);

  const unavailable = await learningEvidence([{ ...unprepared, abstract: "" }], async () => { throw Error("offline"); });
  assert.equal(unavailable[0].scope, "unavailable");
  assert.deepEqual(unavailable[0].sources, []);
  assert.doesNotMatch(assistantPrompt({
    kind: learningAiCapability, mode: "recall", input: "My recall", generateCards: true, papers: unavailable, history: [], earlierQuestions: [],
  }).instructions, /"evidenceQuote"/);
});

test("editorial seed summaries and wrong-version redirects cannot become original evidence", async () => {
  const seed = initialState().papers[0];
  const pinned = {
    ...seed, arxivId: `${seed.arxivId}v1`,
    sources: seed.sources.map(source => ({ ...source, url: `${source.url}v1` })),
  };
  const formats: string[] = [];
  const [snapshot] = await learningEvidence([pinned], async (id, format) => {
    formats.push(format);
    if (format === "html") {
      return { body: Buffer.from(quote.repeat(20)), url: `https://arxiv.org/html/${seed.arxivId}v2`, digest: "" };
    }
    return {
      body: Buffer.from(`<blockquote class="abstract">Abstract: ${quote}</blockquote>`),
      url: `https://arxiv.org/abs/${id}`, digest: "",
    };
  });
  assert.deepEqual(formats, ["html", "abs"]);
  assert.equal(snapshot.scope, "abstract");
  assert.deepEqual(snapshot.sources.map(source => [source.excerpt, source.saved]), [[quote, false]]);
});

test("learning admission validates the paper set, shares limits and expires queued work without replay", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    const db = new AssistantDatabase(sql);
    const evidence = await learningEvidence([first]);
    for (let index = 0; index < 20; index++) ordinary(db, first.id, `Question ${index}`, time - 6000 + index * 100);
    const input = request();
    assert.equal((db.execute({ op: "learningCheck", input }, time) as {status: number}).status, 429);
    assert.equal((db.execute({ op: "learningEnqueue", input, evidence }, time) as {status: number}).status, 429);
    const later = time + 3_600_000;
    assert.throws(() => db.execute({ op: "learningEnqueue", input: { ...input, paperIds: [second.id] }, evidence }, later), /does not match/);
    assert.equal(db.execute({ op: "learningGet", id: input.id }, later), null);
    db.execute({ op: "learningEnqueue", input, evidence }, later);
    assert.equal((db.execute({ op: "learningGet", id: input.id }, later + 120_001) as LearningAiResult).status, "failed");
    assert.deepEqual(db.execute({ op: "claim", capability: learningAiCapability }, later + 120_001), { request: null });
    assert.equal(learningAiRequestSchema.safeParse({ ...input, generateCards: true, paperIds: [first.id, second.id] }).success, false);
    assert.equal(learningAiRequestSchema.safeParse({ ...input, input: "" }).success, false);
  } finally { sql.close(); }
});

test("authenticated HTTP and worker paths persist a synthesis turn through signed storage without a model call", async t => {
  const signedSecret = "fixture-storage-secret-of-at-least-thirty-two-bytes";
  const workerToken = "fixture-worker-credential";
  const environment = {
    NODE_ENV: "development", AFTERIMAGE_STORAGE: "macserver", AFTERIMAGE_BACKEND_URL: "https://bridge.example",
    AFTERIMAGE_BACKEND_TOKEN: signedSecret, AFTERIMAGE_WORKER_TOKEN: workerToken,
    VERCEL: "", AFTERIMAGE_ACCESS_KEY: "", AFTERIMAGE_CF_ACCESS_CLIENT_ID: undefined, AFTERIMAGE_CF_ACCESS_CLIENT_SECRET: undefined,
  };
  const initialEnvironment = new Map(Object.keys(environment).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const sql = new DatabaseSync(":memory:");
  t.after(() => {
    for (const [key, value] of initialEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    sql.close();
  });
  const db = new AssistantDatabase(sql);
  const seen = new Map<string, number>();
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.href, "https://bridge.example/internal/storage");
    const body = init.body as string;
    assert.ok(verifyBackendRequest(new Headers(init.headers), body, signedSecret, seen));
    const message = JSON.parse(body);
    if (message.action === "snapshot") return Response.json({ version: 1, data: { ...initialState(), papers: [first, second] } });
    assert.equal(message.action, "assistant");
    return Response.json(db.execute(message.operation as AssistantOperation));
  });

  const input = request({ mode: "synthesis", input: "", paperIds: [first.id, second.id], focus: "Credit assignment" });
  const base = "https://afterimage.example/api/learning/ai";
  const submit = (origin = "https://afterimage.example", body: unknown = input) => POST(new Request(base, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  Object.assign(process.env, { NODE_ENV: "production" });
  assert.equal((await submit()).status, 401);
  assert.equal((await GET(new Request(`${base}?id=${input.id}`))).status, 401);
  Object.assign(process.env, { NODE_ENV: "development" });
  assert.equal((await submit("https://foreign.example")).status, 403);
  assert.equal((await submit(undefined, { ...input, paperIds: ["not-in-library"] })).status, 404);
  assert.equal((await submit(undefined, { ...input, paperIds: [first.id, first.id] })).status, 400);
  assert.equal((await submit(undefined, { ...input, input: "x".repeat(64_001) })).status, 413);
  const submitted = await submit();
  assert.equal(submitted.status, 200);
  assert.equal(submitted.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Object.keys(await submitted.json()).sort(), ["conversationId", "id"]);
  const poll = () => GET(new Request(`${base}?id=${input.id}`));
  assert.deepEqual(await (await poll()).json(), { status: "queued", answer: "" });
  assert.equal((await GET(new Request(`${base}?id=${randomUUID()}`))).status, 404);
  assert.equal((await workerPost(new Request("https://afterimage.example/api/assistant/worker", {
    method: "POST", body: JSON.stringify({ action: "claim", protocol: 2, capability: learningAiCapability }),
  }))).status, 401);

  await runAssistantWorker({
    signal: new AbortController().signal, once: true,
    api: async command => {
      const reply = await workerPost(new Request("https://afterimage.example/api/assistant/worker", {
        method: "POST", headers: { authorization: `Bearer ${workerToken}` }, body: JSON.stringify(command),
      }));
      assert.equal(reply.status, 200);
      return await reply.json() as WorkerReply;
    },
    stream: async (context, onText) => {
      const prompt = assistantPrompt(context);
      assert.match(prompt.instructions, /monthly research synthesis/);
      assert.match(prompt.instructions, /falsifiable open question/);
      assert.equal(JSON.parse(prompt.input).focus, input.focus);
      onText("Compare the group estimator [source:p1-s1] with the value model [source:p2-s1].");
    },
  });
  const result = await (await poll()).json() as LearningAiResult;
  assert.equal(result.status, "complete");
  assert.match(result.answer, /2401\.00001.*2401\.00002/);
  assert.equal(result.cards, undefined);
  assert.doesNotMatch(JSON.stringify(result), /leaseToken|excerpt|Credit assignment/);
});

test("the recall prompt names all eight dimensions and implementation mode sets a concrete exercise", async () => {
  const papers = await learningEvidence([first]);
  const context: LearningContext = { kind: learningAiCapability, mode: "recall", input: "Recall", generateCards: true, papers, history: [], earlierQuestions: [] };
  const recall = assistantPrompt(context);
  for (const dimension of ["Motivation", "Prior work", "Insight", "Mechanism", "Evidence", "Limitations", "Connections", "Ideas"]) {
    assert.ok(recall.instructions.includes(dimension));
  }
  assert.match(recall.instructions, /3–7 distinct objects/);
  assert.match(recall.instructions, /verbatim passage/);
  const implementation = assistantPrompt({ ...context, mode: "implementation", generateCards: false, input: "" });
  assert.match(implementation.instructions, /core invariants, edge cases/);
  assert.match(implementation.instructions, /hand-checkable test/);
  assert.doesNotMatch(implementation.instructions, /3–7 distinct objects/);
});

test("interviews revisit difficult retrieval prompts from the selected papers without sending solutions or notes", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    const {LearningDatabase} = await import("../src/lib/learning-storage");
    const library = initialState();
    library.papers = [first, second];
    sql.exec("CREATE TABLE state(id INTEGER PRIMARY KEY,data TEXT)");
    sql.prepare("INSERT INTO state VALUES(1,?)").run(JSON.stringify(library));
    const db = new AssistantDatabase(sql), practice = new LearningDatabase(sql);
    const cards = [first, second, first].map((p, i) => ({
      id: randomUUID(), paperId: p.id, conceptIds: [], question: "Challenge " + i, answer: "Private solution",
    }));
    const earlier = time - 3 * 86400000;
    practice.execute({op:"save",revision:0,action:{type:"cards",cards}}, earlier);
    cards.forEach((card,index) => practice.execute({op:"save",revision:index+1,
      action:{type:"grade",id:card.id,grade:index===2?"good":"hard"}},time-10000));
    const input = request({mode:"interview",input:""});
    db.execute({op:"learningEnqueue", input, evidence:await learningEvidence([first])},time);
    const {context} = db.execute({op:"claim",capability:learningAiCapability},time) as {context:LearningContext};
    const payload = assistantPrompt(context).input;
    assert.deepEqual(JSON.parse(payload).difficultQuestions,[{paperId:first.id,question:"Challenge 0"}]);
    assert.doesNotMatch(payload,/Private solution|Challenge 1|Challenge 2/);
  } finally { sql.close(); }
});
