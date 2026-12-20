interface StreamingMessageSegment {
  mode: "markdown" | "text";
  text: string;
}

export function segmentStreamingMessage(text: string): StreamingMessageSegment[] {
  let boundary = 0;
  let offset = 0;
  let fence: string | undefined;

  // Keep the changing paragraph or open fence as text. Splitting at a blank line inside
  // a fence would give the highlighter and the Copy button only part of the code.
  for (const line of text.split("\n")) {
    const end = offset + line.length + 1;
    const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    const mark = match?.[1];
    if (match && mark) {
      const rest = line.slice(match[0].length);
      if (fence) {
        if (mark.startsWith(fence) && !rest.trim()) {
          fence = undefined;
          boundary = end;
        }
      } else if (mark[0] !== "`" || !rest.includes("`")) {
        fence = mark;
        boundary = offset;
      }
    } else if (!fence && !line.trim()) {
      boundary = end;
    }
    offset = end;
  }

  const head = text.slice(0, boundary);
  const tail = text.slice(boundary);
  return [...(head.trim().length > 0 ? [{mode: "markdown" as const, text: head}] : []), ...(tail.length > 0 ? [{mode: "text" as const, text: tail}] : [])];
}
