import { createHash } from "node:crypto";
import { load } from "cheerio";
import { fetchArxiv, arxivResource } from "./assistant-evidence";
import { catalog } from "./catalog";
import { canonicalLearningSource, type LearningPaperEvidence } from "./learning-ai";
import { hasSubstantiveSourceBody, isSourcePlaceholder, sourcesFromHtml } from "./source-extraction";
import type { Paper, Source } from "./types";

const seedSummaries = new Map(catalog.map(paper => [paper.arxivId, paper.abstract.trim()]));

function primarySources(sources: Source[], arxivId: string) {
  const seen = new Set<string>();
  return sources.filter(source => {
    if (!source.id || source.id.length > 160 || seen.has(source.id) || !source.excerpt.trim() ||
      isSourcePlaceholder(source.excerpt) || !canonicalLearningSource(source.url, arxivId)) return false;
    seen.add(source.id);
    return true;
  });
}

function shorten(text: string, limit: number) {
  if (text.length <= limit) return text;
  const notice = "\n[Excerpt shortened]\n";
  const head = Math.floor((limit - notice.length) * 0.75);
  return text.slice(0, head) + notice + text.slice(-(limit - notice.length - head));
}

export async function learningEvidence(papers: Paper[], fetchOriginal = fetchArxiv): Promise<LearningPaperEvidence[]> {
  const paperBudget = Math.floor(80_000 / papers.length);
  const signal = AbortSignal.timeout(18_000);
  async function capture(paper: Paper): Promise<LearningPaperEvidence> {
    const abstractUrl = arxivResource(paper.arxivId, "abs").href;
    const seedSummary = seedSummaries.get(paper.arxivId.replace(/v\d+$/, ""));
    // The starter catalog labels its editorial summaries as abstracts. They are
    // useful in the reader but do not establish a quotation from the paper.
    const saved = primarySources(paper.sources, paper.arxivId)
      .filter(source => source.id !== "abstract" || source.excerpt.trim() !== seedSummary);
    let abstract = saved.find(source => source.id === "abstract");
    if (!abstract && paper.abstract.trim() && paper.abstract.trim() !== seedSummary) {
      abstract = { id: "abstract", label: "Original paper · abstract", url: abstractUrl, excerpt: paper.abstract };
    }
    let sources = saved.filter(source => source.id !== "abstract");
    if (!hasSubstantiveSourceBody(sources) && !signal.aborted) {
      try {
        const original = await fetchOriginal(paper.arxivId, "html", 12_000_000, signal);
        const url = canonicalLearningSource(original.url, paper.arxivId);
        if (!url) throw Error("Original HTML changed paper version.");
        const arxivId = url.pathname.slice("/html/".length);
        const extracted = sourcesFromHtml({ ...paper, arxivId, sources: [] }, original.body.toString("utf8"));
        const existingIds = new Set(sources.map(source => source.id));
        sources = [...sources, ...primarySources(extracted, paper.arxivId).filter(source => !existingIds.has(source.id))];
      } catch { /* The available excerpt scope is reported to the tutor. */ }
    }
    if (!abstract && !hasSubstantiveSourceBody(sources) && !signal.aborted) {
      try {
        const original = await fetchOriginal(paper.arxivId, "abs", 1_000_000, signal);
        const url = canonicalLearningSource(original.url, paper.arxivId);
        if (url) {
          const excerpt = load(original.body.toString("utf8"))("blockquote.abstract").first().text().replace(/^\s*Abstract:\s*/, "").trim();
          if (excerpt) abstract = { id: "abstract", label: "Original paper · abstract", url: url.href, excerpt };
        }
      } catch { /* The source is unavailable; maintain the verified scope. */ }
    }
    if (abstract) sources.unshift(abstract);
    const selected = sources.slice(0, 32);
    const sourceBudget = Math.min(16_000, Math.floor(paperBudget / Math.max(1, selected.length)));
    let scope: LearningPaperEvidence["scope"] = "unavailable";
    if (hasSubstantiveSourceBody(selected)) scope = "excerpts";
    else if (selected.some(source => source.id !== "abstract")) scope = "limited";
    else if (selected.length) scope = "abstract";
    const snapshot = {
      paperId: paper.id,
      arxivId: paper.arxivId,
      title: (paper.title.trim() || paper.arxivId).slice(0, 500),
      scope,
      sources: selected.map(source => ({
        ...source,
        label: (source.label.trim() || "Original paper").slice(0, 500),
        excerpt: shorten(source.excerpt.trim(), sourceBudget),
        saved: saved.includes(source),
      })),
    };
    return { ...snapshot, digest: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex") };
  }
  // Bound concurrent downloads and give the entire selection one source-fetch deadline.
  const evidence: LearningPaperEvidence[] = [];
  for (let start = 0; start < papers.length; start += 4) {
    evidence.push(...await Promise.all(papers.slice(start, start + 4).map(capture)));
  }
  return evidence;
}
