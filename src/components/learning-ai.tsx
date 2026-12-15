"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { clientRequest } from "@/lib/client-request";
import { awaitingTutor, withTutorReply, type CardInput } from "@/lib/learning";
import type { LearningAction, LearningData, LearningSession } from "@/lib/learning";
import { normalizeQuestion } from "./learning-common";

type SaveFn = (action: LearningAction) => Promise<boolean>;
type SendOptions = { generateCards?: boolean };
type ServerCard = { paperId: string; question: string; answer: string; sourceId: string };
type Poll = { status: "queued" | "running" | "complete" | "failed" | "cancelled"; answer: string; error?: string; cards?: ServerCard[] };

/** One tutor request in flight. `retry` says whether retrying may reuse the request ID (uncertain delivery). */
export type Run = {
  id: string; input: string; answer: string; options: SendOptions;
  phase: "sending" | "waiting" | "failed" | "stalled"; status?: Poll["status"];
  error?: string; retry?: "same" | "new"; conversationId?: string;
};
export type Proposal = { id: string; paperId: string; question: string; answer: string; sourceId: string; conceptIds: string[]; state: "open" | "saving" | "error"; error?: string };

function savedSuggestions(proposals: Proposal[]): CardInput[] {
  return proposals.filter(p => p.question.trim() && p.answer.trim()).map(({id, paperId, conceptIds, question, answer, sourceId}) =>
    ({id, paperId, conceptIds, question, answer, sourceId}));
}

const JSON_HEADERS = { "Content-Type": "application/json" };
const MAX_WAIT = 12 * 60_000;

const wait = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
  signal.addEventListener("abort", done);
});

/**
 * Multi-turn tutor conversation over /api/learning/ai. A request is posted once; uncertain delivery is never
 * replayed automatically. The user decides to retry, and the same request ID keeps that retry idempotent.
 */
export function useConversation({ data, save }: { data: LearningData; save: SaveFn }) {
  const [session, setSessionState] = useState<LearningSession | null>(null);
  const [run, setRunState] = useState<Run | null>(null);
  const [proposals, setProposalsState] = useState<Proposal[]>([]);
  const [added, setAdded] = useState(0);
  const [saveError, setSaveError] = useState("");
  const sessionRef = useRef<LearningSession | null>(null);
  const runRef = useRef<Run | null>(null);
  const proposalsRef = useRef<Proposal[]>([]);
  const focus = useRef<string | undefined>(undefined);
  const control = useRef<AbortController | null>(null);
  const dataRef = useRef(data);
  const saveRef = useRef(save);
  useEffect(() => { dataRef.current = data; saveRef.current = save; });

  const setSession = useCallback((next: LearningSession | null) => { sessionRef.current = next; setSessionState(next); }, []);
  const setRun = useCallback((next: Run | null) => { runRef.current = next; setRunState(next); }, []);
  const setProposals = useCallback((update: (list: Proposal[]) => Proposal[]) => {
    proposalsRef.current = update(proposalsRef.current);
    setProposalsState(proposalsRef.current);
  }, []);

  const persist = useCallback(async (next: LearningSession) => {
    const ok = await saveRef.current({ type: "session", session: next });
    setSaveError(ok ? "" : "This is on screen but couldn't be saved to your history yet.");
    return ok;
  }, []);

  const propose = useCallback((cards: ServerCard[] | undefined, within: LearningSession) => {
    if (!cards?.length) return;
    const { depths, cards: existing } = dataRef.current;
    const seen = new Set([...existing.map(card => normalizeQuestion(card.question)), ...proposalsRef.current.map(p => normalizeQuestion(p.question))]);
    const fresh = cards.filter(card => {
      const key = normalizeQuestion(card.question);
      if (!within.paperIds.includes(card.paperId) || (depths[card.paperId] ?? "reference") === "reference" || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map((card): Proposal => ({ id: crypto.randomUUID(), ...card, conceptIds: [], state: "open" }));
    if (fresh.length) setProposals(list => [...list, ...fresh]);
  }, [setProposals]);

  const execute = useCallback(async (initial: Run) => {
    const base = sessionRef.current;
    if (!base) return;
    control.current?.abort();
    const ctrl = new AbortController();
    control.current = ctrl;
    let current = initial;
    const update = (patch: Partial<Run>) => {
      if (ctrl.signal.aborted) return;
      current = { ...current, ...patch };
      setRun(current);
    };
    let conversationId = current.conversationId;
    update({ phase: conversationId ? "waiting" : "sending", error: undefined });
    if (!conversationId) {
      try {
        const body = {
          id: current.id, mode: base.mode, paperIds: base.paperIds, input: current.input,
          ...(base.conversationId ? { conversationId: base.conversationId } : {}),
          generateCards: Boolean(current.options.generateCards),
          ...(focus.current ? { focus: focus.current } : {}),
        };
        const response = await clientRequest("/api/learning/ai", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body), signal: ctrl.signal });
        const payload = await response.json().catch(() => ({})) as { conversationId?: string; error?: string };
        if (!response.ok || typeof payload.conversationId !== "string") {
          return update({ phase: "failed", error: payload.error || "The tutor couldn't take this request.", retry: response.status >= 500 ? "same" : "new" });
        }
        conversationId = payload.conversationId;
      } catch (error) {
        return update({ phase: "failed", error: (error as Error).message || "The connection was interrupted.", retry: "same" });
      }
    }
    if (ctrl.signal.aborted) return;
    if (base.pending?.id !== current.id) {
      const pending = awaitingTutor(base, conversationId, current.id, current.input, !!current.options.generateCards, focus.current);
      setSession(pending);
      void persist(pending);
    }
    update({ phase: "waiting", conversationId });

    const started = Date.now();
    let delay = 1200, failures = 0;
    while (!ctrl.signal.aborted) {
      await wait(delay, ctrl.signal);
      if (ctrl.signal.aborted) return;
      try {
        const response = await clientRequest(`/api/learning/ai?id=${current.id}`, { signal: ctrl.signal });
        const body = await response.json().catch(() => ({})) as Partial<Poll> & { error?: string };
        if (!response.ok || !body.status) throw new Error(body.error || "Couldn't read the tutor's progress.");
        failures = 0;
        if (body.status === "complete") {
          const latest = sessionRef.current;
          if (ctrl.signal.aborted || !latest) return;
          if (!body.answer?.trim()) return update({ phase: "failed", error: "The tutor returned an empty response.", retry: "new" });
          propose(body.cards, latest);
          const next = withTutorReply(latest, current.input, body.answer, savedSuggestions(proposalsRef.current));
          setSession(next);
          setRun(null);
          void persist(next);
          return;
        }
        if (body.status === "failed" || body.status === "cancelled") {
          return update({ phase: "failed", status: body.status, answer: "", error: body.error || (body.status === "cancelled" ? "This request was cancelled." : "The tutor couldn't finish this response."), retry: "new" });
        }
        update({ status: body.status, answer: body.answer ?? "" });
      } catch (error) {
        if (ctrl.signal.aborted) return;
        if (++failures >= 4) return update({ phase: "stalled", error: (error as Error).message });
      }
      if (Date.now() - started > MAX_WAIT) return update({ phase: "stalled", error: "The tutor is taking unusually long." });
      delay = Math.min(4000, Math.round(delay * 1.25));
    }
  }, [persist, propose, setRun, setSession]);

  const begin = useCallback((next: LearningSession | null, options?: { focus?: string }) => {
    control.current?.abort();
    focus.current = options?.focus?.trim() || next?.focus;
    setSession(next);
    setRun(null);
    setSaveError("");
    setAdded(0);
    const saved = new Set(dataRef.current.cards.map(card => card.id));
    const concepts = new Set(dataRef.current.concepts.map(c => c.id));
    setProposals(() => (next?.suggestions ?? []).flatMap(card => card.sourceId && !saved.has(card.id)
      ? [{...card, sourceId: card.sourceId, conceptIds: card.conceptIds.filter(id => concepts.has(id)), state: "open" as const}] : []));
    // An acknowledged submission resumes by ID. Do not post the answer twice.
    if (next?.pending && next.conversationId) {
      const {id, input, generateCards} = next.pending;
      void execute({id, input, answer: "", options: {generateCards}, phase: "waiting", conversationId: next.conversationId});
    }
  }, [execute, setProposals, setRun, setSession]);

  const send = useCallback((input: string, options: SendOptions = {}) => {
    if (!sessionRef.current || (runRef.current && runRef.current.phase !== "failed")) return;
    void execute({ id: crypto.randomUUID(), input: input.trim(), answer: "", options, phase: "sending" });
  }, [execute]);

  /** Deliberate retry. Uncertain delivery reuses the request ID so the server can de-duplicate it. */
  const retry = useCallback(() => {
    const failed = runRef.current;
    if (!failed || failed.phase !== "failed") return;
    void execute(failed.retry === "same" ? { ...failed, answer: "" } : { ...failed, id: crypto.randomUUID(), answer: "", conversationId: undefined, status: undefined });
  }, [execute]);
  const recheck = useCallback(() => { if (runRef.current?.phase === "stalled") void execute(runRef.current); }, [execute]);
  const dismissRun = useCallback(() => { control.current?.abort(); setRun(null); }, [setRun]);

  const complete = useCallback(async () => {
    const latest = sessionRef.current;
    if (!latest?.turns.length) return false;
    const now = new Date().toISOString();
    const next = { ...latest, pending: undefined, completedAt: now, updatedAt: now, suggestions: savedSuggestions(proposalsRef.current) };
    if (!await persist(next)) return false;
    if (sessionRef.current?.id === next.id) setSession(next);
    return true;
  }, [persist, setSession]);
  const retrySave = useCallback(() => { if (sessionRef.current?.turns.length) void persist(sessionRef.current); }, [persist]);

  const edit = useCallback((id: string, patch: Partial<Pick<Proposal, "question" | "answer" | "conceptIds">>) =>
    setProposals(list => list.map(p => p.id === id ? { ...p, ...patch, state: p.state === "error" ? "open" : p.state } : p)), [setProposals]);
  const rememberSuggestions = useCallback(() => {
    if (!sessionRef.current) return;
    const next = {...sessionRef.current, suggestions: savedSuggestions(proposalsRef.current)};
    setSession(next);
    void persist(next);
  }, [persist, setSession]);
  const dismiss = useCallback((id: string) => {
    setProposals(list => list.filter(p => p.id !== id));
    rememberSuggestions();
  }, [rememberSuggestions, setProposals]);
  const accept = useCallback(async (ids: string[]) => {
    const chosen = proposalsRef.current.filter(p => ids.includes(p.id) && p.state !== "saving" && p.question.trim() && p.answer.trim());
    if (!chosen.length) return false;
    const sessionId = sessionRef.current?.id;
    const keys = new Set(chosen.map(p => p.id));
    setProposals(list => list.map(p => keys.has(p.id) ? { ...p, state: "saving", error: undefined } : p));
    const ok = await saveRef.current({ type: "cards", cards: chosen.map(p => ({
      id: p.id, paperId: p.paperId, conceptIds: p.conceptIds, question: p.question.trim(), answer: p.answer.trim(), sourceId: p.sourceId,
    })) });
    if (sessionRef.current?.id !== sessionId) return ok;
    if (ok) setAdded(count => count + chosen.length);
    setProposals(list => ok ? list.filter(p => !keys.has(p.id)) : list.map(p => keys.has(p.id) ? { ...p, state: "error", error: "Couldn't save. Try again." } : p));
    if (ok) rememberSuggestions();
    return ok;
  }, [rememberSuggestions, setProposals]);

  useEffect(() => () => control.current?.abort(), []);
  return { session, run, proposals, added, saveError, begin, send, retry, recheck, dismissRun, complete, retrySave, edit, dismiss, accept };
}
export type Conversation = ReturnType<typeof useConversation>;
