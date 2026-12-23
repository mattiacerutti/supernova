type SearchPosition = {readonly id: string; readonly updatedAt: string};

export function encodeCursor(record: SearchPosition): string {
  return Buffer.from(JSON.stringify({id: record.id, updatedAt: record.updatedAt})).toString("base64url");
}

export function decodeCursor(cursor: string): SearchPosition {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {id?: unknown; updatedAt?: unknown};
    if (typeof value.id === "string" && typeof value.updatedAt === "string") return {id: value.id, updatedAt: value.updatedAt};
  } catch {}
  throw new Error("The search cursor is invalid.");
}
