import { paperLinks } from "@/lib/practice-links";

export function PracticeSources({answer}: {answer: string}) {
  const sources = paperLinks(answer);
  if (!sources.length) return null;
  return <details>
    <summary className="text-button">Open cited passages ({sources.length})</summary>
    {sources.map(({href, label}) => <div key={href}>
      <a href={href} target="_blank" rel="noreferrer">{label} ↗</a>
    </div>)}
  </details>;
}
