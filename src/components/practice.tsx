"use client";
import { useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useApp } from "./app-context";
import { LearningWorkspace } from "./learning-workspace";

export function Practice({paperId}: {paperId?: string}) {
  const {state} = useApp();
  const router = useRouter();
  const papers = useMemo(() => state?.papers.filter(p => state.entries[p.id] || p.id === paperId)
    .sort((a, b) => {
      const rank = (id: string) => ({read: 0, reading: 1, saved: 2, archived: 3})[state.entries[id]?.status] ?? 4;
      return rank(a.id) - rank(b.id) || (state.entries[b.id]?.updatedAt || "").localeCompare(state.entries[a.id]?.updatedAt || "");
    }) ?? [], [state, paperId]);
  const openPaper = useCallback((id: string) => router.push(`/papers/${encodeURIComponent(id)}`), [router]);
  const dueChanged = useCallback((count: number) => {
    document.title = `${count ? `(${count}) ` : ""}Practice · Afterimage`;
  }, []);
  if (!state) return null;
  return <LearningWorkspace papers={papers} initialPaperId={papers.find(p => p.id === paperId)?.id}
    onOpenPaper={openPaper} onDueChange={dueChanged} />;
}
