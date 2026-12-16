import { bodyTooLarge, requestBody } from "@/lib/learning-body";
import { z } from "zod";
import { authenticated, sameOrigin } from "@/lib/auth";
import { assistantStore } from "@/lib/assistant-storage";
import { learningAiRequestSchema, type LearningAiRejection, type LearningAiResult, type LearningAiSubmission } from "@/lib/learning-ai";
import { learningEvidence } from "@/lib/learning-ai-evidence";
import { snapshot } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "private, no-store" };
const uuid = z.string().uuid();
const maxBodyBytes = 64_000;
const invalidRequest = "Choose up to 12 different saved papers and enter a valid learning request.";

function error(message: string, status: number) {
  return Response.json({ error: message }, { status, headers });
}

export async function POST(req: Request) {
  if (!(await authenticated())) return error("Sign in to use AI practice.", 401);
  if (!sameOrigin(req)) return error("Invalid origin.", 403);
  let body: unknown;
  try { body = await requestBody(req, maxBodyBytes); }
  catch { return error(invalidRequest, 400); }
  if (body === bodyTooLarge) return error("The learning request is too large.", 413);
  const parsed = learningAiRequestSchema.safeParse(body);
  if (!parsed.success) {
    if (body && typeof body === "object" && "id" in body && !("sessionId" in body))
      return error("Reload Practice before starting another tutor request.", 400);
    return error(invalidRequest, 400);
  }
  const input = parsed.data;

  try {
    const existing = await assistantStore<LearningAiSubmission | LearningAiRejection | null>({ op: "learningCheck", input });
    if (existing) return "error" in existing ? error(existing.error, existing.status) : Response.json(existing, { headers });

    const { data } = await snapshot();
    const library = new Map(data.papers.map(paper => [paper.id, paper]));
    const selected = input.paperIds.map(id => library.get(id));
    if (selected.some(paper => !paper)) return error("One or more selected papers are unavailable.", 404);
    const evidence = await learningEvidence(selected.filter(paper => paper !== undefined));
    const result = await assistantStore<LearningAiSubmission | LearningAiRejection>({ op: "learningEnqueue", input, evidence });
    return "error" in result ? error(result.error, result.status) : Response.json(result, { headers });
  } catch {
    return error("Could not confirm the learning request. Check its status before trying again.", 503);
  }
}

export async function GET(req: Request) {
  if (!(await authenticated())) return error("Sign in to use AI practice.", 401);
  const parsed = uuid.safeParse(new URL(req.url).searchParams.get("id"));
  if (!parsed.success) return error("Invalid learning request ID.", 400);
  try {
    const result = await assistantStore<LearningAiResult | null>({ op: "learningGet", id: parsed.data });
    return result ? Response.json(result, { headers }) : error("Learning request not found.", 404);
  } catch {
    return error("Could not load this learning request.", 503);
  }
}
