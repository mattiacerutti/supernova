import {isValidElement} from "react";
import type {ComponentProps} from "react";
import {defaultRemarkPlugins, Streamdown} from "streamdown/core";
import type {Components} from "streamdown/core";
import CodeBlock from "@/features/sessions/components/timeline/items/assistant/code-block";
import {markOpenFences} from "@/features/sessions/lib/timeline/message/code-fences";
import {cacheParsedMarkdown} from "@/features/sessions/lib/timeline/message/markdown-cache";
import {cn} from "@/lib/cn";

function languageFromClassName(className: string | undefined): string | undefined {
  return className?.match(/language-([^\s]+)/)?.[1];
}

const streamingPlugins = [...Object.values(defaultRemarkPlugins), markOpenFences];
const settledPlugins = [...Object.values(defaultRemarkPlugins), cacheParsedMarkdown];
const animation = {animation: "fadeIn", duration: 300, easing: "ease-out", stagger: 0} as const;
const smallHeading = "mb-2 mt-4 text-sm font-medium text-ink first:mt-0";

const components: Components = {
  a: ({children, href, title}) => (
    <a className="text-ink underline decoration-border-strong underline-offset-4 transition hover:decoration-ink-muted" href={href} rel="noreferrer" target="_blank" title={title}>
      {children}
    </a>
  ),
  blockquote: ({children}) => <blockquote className="my-4 border-l border-border pl-3 text-ink-muted">{children}</blockquote>,
  code: ({children, className}) => <code className={cn("rounded bg-overlay-pressed px-1 py-0.5 font-mono text-xs text-ink", className)}>{children}</code>,
  h1: ({children}) => <h1 className="mb-3 mt-5 text-base font-semibold text-ink first:mt-0">{children}</h1>,
  h2: ({children}) => <h2 className="mb-3 mt-5 text-sm font-semibold text-ink first:mt-0">{children}</h2>,
  h3: ({children}) => <h3 className={smallHeading}>{children}</h3>,
  h4: ({children}) => <h4 className={smallHeading}>{children}</h4>,
  h5: ({children}) => <h5 className={smallHeading}>{children}</h5>,
  h6: ({children}) => <h6 className={smallHeading}>{children}</h6>,
  hr: () => <hr className="my-6 border-border-muted" />,
  img: "img",
  li: ({children, className}) => <li className={cn("my-1 pl-1 marker:text-ink-faint", className === "task-list-item" && "list-none")}>{children}</li>,
  ol: ({children, start}) => (
    <ol className="my-3 list-decimal space-y-1 pl-6" start={start}>
      {children}
    </ol>
  ),
  p: ({children}) => <p className="mb-3 last:mb-0">{children}</p>,
  pre: ({children}) => {
    const codeElement = isValidElement<ComponentProps<"code">>(children) ? children : undefined;
    const code = String(codeElement?.props.children ?? "").replace(/\n$/, "");
    return <CodeBlock code={code} language={languageFromClassName(codeElement?.props.className)} pendingTitle={codeElement?.props.title} />;
  },
  strong: "strong",
  table: ({children}) => (
    <div className="my-4 overflow-hidden rounded-xl border border-border-muted">
      <div className="scroll-fade-x overflow-x-auto" data-scrollable>
        <table className="w-full border-collapse text-left text-sm">{children}</table>
      </div>
    </div>
  ),
  tbody: "tbody",
  td: ({children, style}) => (
    <td className="border-t border-border-muted px-3 py-2 text-ink" style={style}>
      {children}
    </td>
  ),
  th: ({children, style}) => (
    <th className="px-3 py-2 font-medium text-ink" style={style}>
      {children}
    </th>
  ),
  thead: "thead",
  tr: "tr",
  ul: ({children}) => <ul className="my-3 list-disc space-y-1 pl-6">{children}</ul>,
};

interface AssistantMessageContentProps {
  readonly children: string;
  readonly className?: string;
  readonly mode?: "markdown" | "text";
  readonly streaming?: boolean;
}

export default function AssistantMessageContent(props: AssistantMessageContentProps) {
  const {children, className, mode = "markdown", streaming = false} = props;
  const styles = cn("session-markdown min-w-0 max-w-full text-sm leading-7 wrap-break-word text-ink", className);
  if (mode === "text") return <div className={cn(styles, "whitespace-pre-wrap")}>{children}</div>;

  // Auto-repair can append Markdown delimiters to literal code, including what Copy writes.
  return (
    <Streamdown
      animated={animation}
      className={styles}
      components={components}
      controls={false}
      isAnimating={streaming}
      mode={streaming ? "streaming" : "static"}
      parseIncompleteMarkdown={false}
      remarkPlugins={streaming ? streamingPlugins : settledPlugins}
    >
      {children}
    </Streamdown>
  );
}
