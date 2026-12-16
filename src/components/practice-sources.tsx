import { memo } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { paperLinks } from "@/lib/practice-links";
import { citationMarkdown } from "./assistant-answer";
import styles from "./learning.module.css";

const math: Options["rehypePlugins"] = [[rehypeKatex, { trust: false, strict: "ignore", throwOnError: false, maxExpand: 500 }]];

// The bridge has already resolved source aliases. Expose only its canonical
// arXiv links. Arbitrary Markdown links, embedded images and HTML stay inert.
export const PracticeSources = memo(function PracticeSources({answer}: {answer: string}) {
  const sources = paperLinks(answer);
  return <div className={`assistant-answer ${styles.prose}`}>
    <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={math} components={{
      a({ href, children }) {
        const index = sources.findIndex(source => source.href === href);
        if (index < 0) return <>{children}</>;
        const source = sources[index];
        return <a className={styles.sourceLink} href={source.href} title={source.label} aria-label={`Source ${index + 1}, ${source.label}`}
          target="_blank" rel="noreferrer">[{index + 1}]</a>;
      },
      img() { return null; },
      table({children}) { return <div className="assistant-table-scroll" tabIndex={0} role="region" aria-label="Answer table"><table>{children}</table></div>; },
    }}>{citationMarkdown(answer)}</ReactMarkdown>
    {sources.length > 0 && <details>
      <summary className="text-button">Open cited passages ({sources.length})</summary>
      {sources.map(({href, label}, i) => <div key={href}>
        <a href={href} target="_blank" rel="noreferrer">[{i + 1}] {label} ↗</a>
      </div>)}
    </details>}
  </div>;
});
