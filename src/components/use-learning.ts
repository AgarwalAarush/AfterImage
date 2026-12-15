"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clientRequest } from "@/lib/client-request";
import { emptyLearning, mergePractice, type LearningAction, type PracticePage } from "@/lib/learning";

async function readPage(url: string, init?: RequestInit): Promise<PracticePage> {
  const response = await clientRequest(url, init);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Could not open practice. Please reload.");
  return body;
}

export function useLearning() {
  const [data, setData] = useState(emptyLearning);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const current = useRef(data);
  const chain = useRef(Promise.resolve());
  const ready = useRef(false);

  const reload = useCallback(() => {
    chain.current = chain.current.then(async () => {
      ready.current = false;
      setLoading(true);
      setError("");
      try {
        let next = emptyLearning();
        let cursor = 0;
        do {
          const page = await readPage(cursor ? `/api/learning?cursor=${cursor}&revision=${next.revision}` : "/api/learning");
          next = mergePractice(next, page);
          cursor = page.cursor ?? 0;
        } while (cursor);
        setData(current.current = next);
        ready.current = true;
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    });
  }, []);
  useEffect(() => { reload(); }, [reload]);

  // Serialize dependent writes (e.g. save a concept, then link a card to it).
  // A lost response may mean a write committed. Do not replay it.
  const save = useCallback((action: LearningAction) => {
    const result = chain.current.then(async () => {
      if (!ready.current) return false;
      try {
        const page = await readPage("/api/learning", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, revision: current.current.revision }),
        });
        setData(current.current = mergePractice(current.current, page));
        setError("");
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    });
    chain.current = result.then(() => {});
    return result;
  }, []);
  return { data, loading, error, save, reload };
}
