import {LRUCache} from "lru-cache";
import type {Parser, Plugin} from "unified";

/** One budget across processors for the same Markdown dialect. Size counts source characters, not heap bytes. */
const cache = new LRUCache<string, ReturnType<Parser>>({max: 100, maxSize: 150_000, sizeCalculation: (_tree, source) => Math.max(1, source.length)});

/** Only installed for settled messages: streaming prefixes would evict the history we scroll back to. */
export const cacheParsedMarkdown: Plugin = function () {
  const parse = this.parser;
  if (!parse) return;
  this.parser = (source, file) => {
    if (source.length > cache.maxSize) return parse(source, file);
    const cached = cache.get(source);
    // Downstream plugins can mutate the tree. Never pass them the cached copy.
    if (cached) return structuredClone(cached);
    const tree = parse(source, file);
    cache.set(source, structuredClone(tree));
    return tree;
  };
};
