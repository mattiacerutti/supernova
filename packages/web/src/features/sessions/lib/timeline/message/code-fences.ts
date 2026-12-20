import type {} from "remark-parse";
import type {Plugin} from "unified";

/** Streamdown's block-wide incomplete flag misses fences nested in lists and quotes.
 * The parser emits one token for the opener and a second only for a valid closer. */
export const markOpenFences: Plugin = function () {
  const data = this.data();
  data.fromMarkdownExtensions ??= [];
  data.fromMarkdownExtensions.push({
    enter: {
      codeFencedFence() {
        const code = this.stack.findLast((node) => node.type === "code");
        if (!code) return;
        code.data ??= {};
        const properties = (code.data.hProperties ??= {});
        if (properties.title) delete properties.title;
        else properties.title = "Waiting for the closing code fence";
      },
    },
  });
};
