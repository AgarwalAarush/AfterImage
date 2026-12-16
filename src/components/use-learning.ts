"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clientRequest } from "@/lib/client-request";
import { emptyLearning, mergePractice, type Concept, type LearningAction, type LearningData, type LearningSession, type PracticePage } from "@/lib/learning";

async function readPage(url: string, init?: RequestInit): Promise<PracticePage> {
  const response = await clientRequest(url, init);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Could not open practice. Please reload.");
  return body;
}

export type SessionStore = {
  refresh: () => Promise<LearningData | null>;
  saveSession: (action: Extract<LearningAction, {type: "sessionDetails"}>) => Promise<LearningSession | null>;
};

export function useLearning() {
  const [data, setData] = useState(emptyLearning);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const current = useRef(data);
  const chain = useRef(Promise.resolve());
  const ready = useRef(false);

  const refresh = useCallback(() => {
    const result = chain.current.then(async () => {
      try {
        let next = emptyLearning();
        let cursor = 0;
        do {
          const page = await readPage(cursor ? `/api/learning?cursor=${cursor}&revision=${next.revision}` : "/api/learning");
          next = mergePractice(next, page);
          cursor = page.cursor ?? 0;
        } while (cursor);
        setData(current.current = next);
        setError("");
        ready.current = true;
        return next;
      } catch (e) {
        setError((e as Error).message);
        return null;
      }
    });
    chain.current = result.then(() => {});
    return result;
  }, []);
  const reload = useCallback(() => {
    setLoading(true);
    void refresh().finally(() => setLoading(false));
  }, [refresh]);
  useEffect(() => { reload(); }, [reload]);

  // Serialize dependent writes (e.g. save a concept, then link a card to it).
  // A lost response may mean a write committed. Do not replay it.
  const write = useCallback((action: LearningAction, original?: Concept) => {
    const result = chain.current.then(async () => {
      if (!ready.current) return null;
      // A queued refresh can complete after Save was clicked but before the POST.
      if (original && JSON.stringify(current.current.concepts.find(c => c.id === original.id)) !== JSON.stringify(original)) {
        setError("This concept changed elsewhere. Copy your draft before reopening the latest version.");
        return null;
      }
      try {
        const page = await readPage("/api/learning", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, revision: current.current.revision }),
        });
        setData(current.current = mergePractice(current.current, page));
        setError("");
        return page;
      } catch (e) {
        setError((e as Error).message);
        return null;
      }
    });
    chain.current = result.then(() => {});
    return result;
  }, []);
  const save = useCallback(async (action: LearningAction, original?: Concept) => !!await write(action, original), [write]);
  const saveSession: SessionStore["saveSession"] = useCallback(async action => {
    const page = await write(action);
    const item = page?.items.find(item => item.kind === "session" && item.value.id === action.id);
    return item?.kind === "session" ? item.value : null;
  }, [write]);
  return { data, loading, error, save, reload, refresh, saveSession };
}
