import {realpathSync} from "node:fs";

/** The real path, or the path itself when it does not exist. Native: it expands Windows short names (`RUNNER~1`). */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}
