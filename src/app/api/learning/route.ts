import { bodyTooLarge, requestBody } from "@/lib/learning-body";
import { authenticated, sameOrigin } from "@/lib/auth";
import { learningOperation, learningStore } from "@/lib/learning-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) => Response.json(body, {status, headers: {"Cache-Control": "private, no-store"}});

async function run(raw: unknown) {
  const parsed = learningOperation.safeParse(raw);
  if (!parsed.success) return reply({error: "Check the required fields and lengths, then try again."}, 400);
  try {
    const result = await learningStore(parsed.data);
    return reply(result, "status" in result ? result.status : 200);
  } catch {
    return reply({error: "Practice is unavailable. Reload to check your saved work."}, 503);
  }
}

export async function GET(req: Request) {
  if (!await authenticated()) return reply({error: "Sign in to open practice."}, 401);
  const params = new URL(req.url).searchParams;
  if (params.has("summary")) return run({op: "summary"});
  return run(params.has("cursor")
    ? {op: "page", cursor: Number(params.get("cursor")), revision: Number(params.get("revision"))}
    : {op: "page"});
}

export async function POST(req: Request) {
  if (!await authenticated()) return reply({error: "Sign in to open practice."}, 401);
  if (!sameOrigin(req)) return reply({error: "Invalid origin."}, 403);
  if (!req.headers.get("content-type")?.startsWith("application/json")) return reply({error: "JSON required."}, 415);
  let body: unknown;
  try { body = await requestBody(req, 1_000_100); } catch { return reply({error: "Invalid entry."}, 400); }
  if (body === bodyTooLarge) return reply({error: "This entry is too long. Start a new session."}, 413);
  if (!body || typeof body !== "object") return reply({error: "Invalid entry."}, 400);
  if ("op" in body && body.op === "misses") return run(body);
  return run({...body, op: "save"});
}
