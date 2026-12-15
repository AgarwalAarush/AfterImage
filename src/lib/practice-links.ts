// Extract only the canonical arXiv locations emitted by the tutor projection.
// The ordinary Markdown renderer keeps arbitrary links and image embeds inert.
export function paperLinks(text: string) {
  const links = new Map<string, string>();
  const prose = text.replace(/(?:^```|^~~~)[\s\S]*?(?:^```|^~~~|$(?![\s\S]))|`[^`\n]*`/gm, "");
  for (const [, label, href] of prose.matchAll(/\[([^\[\]\n]+)\]\(<(https:\/\/arxiv\.org\/(?:html|abs|pdf)\/(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?(?:#[^<>\s]*)?)>\)/g)) {
    if (!links.has(href)) links.set(href, label);
    if (links.size >= 24) break;
  }
  return [...links].map(([href, label]) => ({href, label}));
}
