import { clientRequest } from "./client-request";
import type { LearningAiRequest, LearningAiResult, LearningAiSubmission } from "./learning-ai";

export async function lookupTutor(id: string, signal?: AbortSignal): Promise<LearningAiResult | null> {
  const response = await clientRequest(`/api/learning/ai?id=${id}`, { signal });
  const result = await response.json().catch(() => ({})) as Partial<LearningAiResult>;
  if (response.status === 404) return null;
  if (!response.ok || result.id !== id || !result.status || !result.conversationId)
    throw new Error(result.error || "Couldn't read the tutor's progress.");
  return result as LearningAiResult;
}

/** Post once. Reconcile uncertain delivery by ID before a deliberate replay. */
export async function submitTutor(request: LearningAiRequest, checkFirst: boolean) {
  if (checkFirst) {
    try {
      const existing = await lookupTutor(request.id);
      if (existing) return existing.sessionId === request.sessionId
        ? existing : {error: "Request identifier is already in use.", retry: "new"} as const;
    } catch {
      return { error: "Couldn't check whether the tutor received your request.", retry: "same" } as const;
    }
  }
  try {
    const response = await clientRequest("/api/learning/ai", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(request)});
    const payload = await response.json().catch(() => ({})) as Partial<LearningAiSubmission> & {error?: string};
    if (response.ok && payload.id === request.id && payload.conversationId) return {conversationId: payload.conversationId};
    if (!response.ok && response.status < 500)
      return {error: payload.error || "The tutor couldn't take this request.", retry: "new"} as const;
  } catch {
    // The POST may have committed before the connection dropped.
  }
  try {
    const existing = await lookupTutor(request.id);
    if (existing?.sessionId === request.sessionId) return existing;
  } catch {
    // A deliberate retry will try to reconcile again before posting.
  }
  return {error: "Couldn't confirm whether the tutor received your request.", retry: "same"} as const;
}
