"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { lookupTutor, submitTutor } from "@/lib/learning-client";
import type { CardInput, LearningAction, LearningData, LearningSession, TutorRequest } from "@/lib/learning";
import type { LearningAiRequest, LearningAiResult } from "@/lib/learning-ai";
import type { SessionStore } from "./use-learning";

type SaveFn = (action: LearningAction) => Promise<boolean>;
type SessionDetails = Extract<LearningAction, {type: "sessionDetails"}>;
type SendOptions = { generateCards?: boolean };

export type Run = {
  id: string; input: string; answer: string; options: SendOptions;
  phase: "sending" | "waiting" | "failed" | "stalled"; status?: LearningAiResult["status"];
  error?: string; retry?: "same" | "new"; conversationId?: string; request?: LearningAiRequest;
};
export type Proposal = { id: string; paperId: string; question: string; answer: string; sourceId: string; conceptIds: string[]; state: "open" | "saving" | "error"; error?: string };

function savedSuggestions(proposals: Proposal[]): CardInput[] {
  return proposals.filter(p => p.question.trim() && p.answer.trim()).map(({id, paperId, conceptIds, question, answer, sourceId}) =>
    ({id, paperId, conceptIds, question: question.trim(), answer: answer.trim(), sourceId}));
}

function fromRequest(request: TutorRequest, options: Partial<Run>): Run {
  return { id: request.id, input: request.input, answer: "", options: {generateCards: request.generateCards}, phase: "waiting", ...options };
}

const MAX_WAIT = 12 * 60_000;

const wait = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
  signal.addEventListener("abort", done);
});

export function useConversation({ data, save, refresh, saveSession }: SessionStore & { data: LearningData; save: SaveFn }) {
  const [session, setSessionState] = useState<LearningSession | null>(null);
  const [run, setRunState] = useState<Run | null>(null);
  const [proposals, setProposalsState] = useState<Proposal[]>([]);
  const [added, setAdded] = useState(0);
  const [savingDetails, setSavingDetails] = useState(false);
  const [saveError, setSaveError] = useState("");
  const sessionRef = useRef<LearningSession | null>(null);
  const runRef = useRef<Run | null>(null);
  const proposalsRef = useRef<Proposal[]>([]);
  const control = useRef<AbortController | null>(null);
  const unsaved = useRef<SessionDetails | null>(null);
  const dataRef = useRef(data);
  useEffect(() => { dataRef.current = data; }, [data]);

  const setSession = useCallback((next: LearningSession | null) => { sessionRef.current = next; setSessionState(next); }, []);
  const setRun = useCallback((next: Run | null) => { runRef.current = next; setRunState(next); }, []);
  const setProposals = useCallback((update: (list: Proposal[]) => Proposal[]) => {
    proposalsRef.current = update(proposalsRef.current);
    setProposalsState(proposalsRef.current);
  }, []);

  const adopt = useCallback((next: LearningSession | null, source: LearningData, keepEdits = false) => {
    setSession(next);
    const saved = new Set(source.cards.map(card => card.id));
    const concepts = new Set(source.concepts.map(concept => concept.id));
    setProposals(list => (next?.suggestions ?? []).flatMap(card => {
      if (!card.sourceId || saved.has(card.id)) return [];
      const edited = keepEdits && list.find(proposal => proposal.id === card.id);
      const proposal = edited || {...card, sourceId: card.sourceId, state: "open" as const};
      return [{...proposal, conceptIds: proposal.conceptIds.filter(id => concepts.has(id))}];
    }));
  }, [setProposals, setSession]);

  const execute = useCallback(async (initial: Run, checkFirst = false) => {
    const base = sessionRef.current;
    if (!base) return;
    control.current?.abort();
    const ctrl = new AbortController();
    control.current = ctrl;
    let current = initial;
    const update = (patch: Partial<Run>) => {
      current = { ...current, ...patch };
      if (!ctrl.signal.aborted) setRun(current);
    };
    const reconcile = (source: LearningData) => {
      const saved = source.sessions.find(session => session.id === base.id) ?? null;
      adopt(saved, source, true);
      if (saved?.pending && saved.conversationId) {
        if (saved.pending.id !== current.id) {
          current = fromRequest(saved.pending, {conversationId: saved.conversationId});
          setRun(current);
        }
        return true;
      }
      setRun(saved?.failed ? fromRequest(saved.failed, {phase: "failed", retry: "new", error: saved.failed.error}) : null);
      return false;
    };

    update({phase: current.conversationId ? "waiting" : "sending", error: undefined});
    if (!current.conversationId && current.request) {
      // Keep the submission and History refresh alive if the user leaves this panel.
      const result = await submitTutor(current.request, checkFirst);
      if (!("conversationId" in result)) {
        if (result.retry === "new" && base.conversationId) {
          const fresh = await refresh();
          if (!ctrl.signal.aborted && fresh) {
            const latest = fresh.sessions.find(s => s.id === base.id) ?? null;
            adopt(latest, fresh, true);
            if (!latest || latest.completedAt) { setRun(null); return; }
          }
        }
        return update({phase: "failed", ...result});
      } else {
        const fresh = await refresh();
        if (ctrl.signal.aborted) return;
        update({phase: "waiting", conversationId: result.conversationId, retry: undefined});
        if (fresh && !reconcile(fresh)) return;
      }
    }
    const started = Date.now();
    let delay = 1200, failures = 0;
    while (!ctrl.signal.aborted) {
      await wait(delay, ctrl.signal);
      if (ctrl.signal.aborted) return;
      try {
        const progress = await lookupTutor(current.id, ctrl.signal);
        if (!progress || progress.status === "complete" || progress.status === "failed" || progress.status === "cancelled") {
          const fresh = await refresh();
          if (ctrl.signal.aborted) return;
          if (!fresh) throw new Error("Couldn't refresh your practice history.");
          if (!reconcile(fresh)) return;
          if (fresh.sessions.find(s => s.id === base.id)?.pending?.id === progress?.id || !progress)
            throw new Error("Couldn't reconcile this request. Check again.");
        } else {
          update({status: progress.status, answer: progress.answer});
        }
        failures = 0;
      } catch (error) {
        if (ctrl.signal.aborted) return;
        if (++failures >= 4) return update({phase: "stalled", error: (error as Error).message});
      }
      if (Date.now() - started > MAX_WAIT) return update({phase: "stalled", error: "The tutor is taking unusually long."});
      delay = Math.min(4000, Math.round(delay * 1.25));
    }
  }, [adopt, refresh, setRun]);

  const begin = useCallback((next: LearningSession | null, options?: { focus?: string }) => {
    control.current?.abort();
    adopt(next && options ? {...next, focus: options.focus?.trim() || undefined} : next, dataRef.current);
    setRun(null);
    unsaved.current = null;
    setSavingDetails(false);
    setSaveError("");
    setAdded(0);
    if (next?.pending && next.conversationId) {
      void execute(fromRequest(next.pending, {conversationId: next.conversationId}));
    } else if (next?.failed) {
      setRun(fromRequest(next.failed, {phase: "failed", retry: "new", error: next.failed.error}));
    }
  }, [adopt, execute, setRun]);

  const send = useCallback((input: string, options: SendOptions = {}) => {
    const base = sessionRef.current;
    const current = runRef.current;
    if (!base || base.completedAt || base.pending || current && (current.phase !== "failed" || current.retry === "same")) return;
    const request = {
      id: base.conversationId ? crypto.randomUUID() : base.id,
      sessionId: base.id, mode: base.mode, paperIds: base.paperIds, input: input.trim(), focus: base.focus,
      generateCards: Boolean(options.generateCards), conversationId: base.conversationId,
      sessionUpdatedAt: base.conversationId ? base.updatedAt : undefined,
    };
    void execute(fromRequest(request, {request, phase: "sending"}));
  }, [execute]);

  const retry = useCallback(async () => {
    const failed = runRef.current;
    const base = sessionRef.current;
    if (!failed || failed.phase !== "failed" || !base) return;
    if (failed.retry === "same") { void execute(failed, true); return; }
    if (base.pending) {
      const fresh = await refresh();
      if (!fresh || runRef.current !== failed || sessionRef.current?.id !== base.id) return;
      const latest = fresh.sessions.find(s => s.id === base.id) ?? null;
      adopt(latest, fresh, true);
      if (!latest || latest.completedAt) { setRun(null); return; }
      if (latest.pending) return;
    }
    send(failed.input, failed.options);
  }, [adopt, execute, refresh, send, setRun]);
  const recheck = useCallback(() => { if (runRef.current?.phase === "stalled") void execute(runRef.current); }, [execute]);

  const persist = useCallback(async (action: SessionDetails) => {
    unsaved.current = action;
    setSavingDetails(true);
    const saved = await saveSession(action);
    if (unsaved.current !== action || sessionRef.current?.id !== action.id) return !!saved;
    setSavingDetails(false);
    if (saved) {
      if (sessionRef.current.updatedAt === action.updatedAt) setSession(saved);
      unsaved.current = null;
    }
    setSaveError(saved ? "" : "Couldn't confirm the changes to this session.");
    return !!saved;
  }, [saveSession, setSession]);

  const complete = useCallback(async () => {
    const latest = sessionRef.current;
    if (!latest?.turns.length || latest.pending || runRef.current?.retry === "same") return false;
    const ok = await persist({type: "sessionDetails", id: latest.id, updatedAt: latest.updatedAt, suggestions: savedSuggestions(proposalsRef.current), finish: true});
    if (ok && sessionRef.current?.id === latest.id) setRun(null);
    return ok;
  }, [persist, setRun]);

  const retrySave = useCallback(async () => {
    const attempt = unsaved.current;
    if (!attempt) return;
    const fresh = await refresh();
    if (!fresh || unsaved.current !== attempt || sessionRef.current?.id !== attempt.id) return;
    const latest = fresh.sessions.find(s => s.id === attempt.id) ?? null;
    if (latest?.updatedAt === attempt.updatedAt) { await persist(attempt); return; }
    adopt(latest, fresh);
    unsaved.current = null;
    const suggestions = latest?.suggestions ?? [];
    const applied = latest && (!attempt.finish || latest.completedAt) && suggestions.length === attempt.suggestions.length
      && suggestions.every((card, index) => {
        const intended = attempt.suggestions[index];
        return card.id === intended.id && card.question === intended.question && card.answer === intended.answer
          && card.paperId === intended.paperId && card.sourceId === intended.sourceId
          && JSON.stringify(card.conceptIds) === JSON.stringify(intended.conceptIds);
      });
    setSaveError(applied || !latest ? "" : "The session changed. Review the latest version before editing again.");
    if (latest?.completedAt || !latest) setRun(null);
  }, [adopt, persist, refresh, setRun]);

  const edit = useCallback((id: string, patch: Partial<Pick<Proposal, "question" | "answer" | "conceptIds">>) =>
    setProposals(list => list.map(p => p.id === id ? { ...p, ...patch, state: p.state === "error" ? "open" : p.state } : p)), [setProposals]);
  const rememberSuggestions = useCallback(() => {
    const latest = sessionRef.current;
    if (latest) void persist({type: "sessionDetails", id: latest.id, updatedAt: latest.updatedAt, suggestions: savedSuggestions(proposalsRef.current)});
  }, [persist]);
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
    const ok = await save({type: "cards", cards: savedSuggestions(chosen)});
    if (sessionRef.current?.id !== sessionId) return ok;
    if (ok) setAdded(count => count + chosen.length);
    setProposals(list => ok ? list.filter(p => !keys.has(p.id)) : list.map(p => keys.has(p.id) ? { ...p, state: "error", error: "Couldn't save. Try again." } : p));
    if (ok) rememberSuggestions();
    return ok;
  }, [rememberSuggestions, save, setProposals]);

  useEffect(() => {
    const current = runRef.current;
    if (control.current?.signal.aborted && current?.conversationId && current.phase === "waiting") void execute(current);
    return () => control.current?.abort();
  }, [execute]);
  const saving = savingDetails || proposals.some(p => p.state === "saving");
  return { session, run, proposals, added, saving, saveError, canRetrySave: Boolean(unsaved.current), begin, send, retry, recheck, complete, retrySave, edit, dismiss, accept };
}
export type Conversation = ReturnType<typeof useConversation>;
