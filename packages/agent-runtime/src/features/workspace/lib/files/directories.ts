import {mkdir} from "node:fs/promises";
import {homedir} from "node:os";
import type {FolderCreatePayload, FolderCreateResult, FolderSuggestionsListPayload, FolderSuggestionsListResult} from "@supernova/contracts/services/workspace/procedures";
import {readFolderPathType, searchFolders} from "@supernova/agent-runtime/features/workspace/lib/files/browse";
import {normalizePathForDisplay} from "@supernova/agent-runtime/features/workspace/lib/files/display";
import {resolveProjectPath} from "@supernova/agent-runtime/lib/project-path";

export async function createDirectory(input: FolderCreatePayload): Promise<FolderCreateResult> {
  const resolvedPath = resolveProjectPath(input.path.trim());
  await mkdir(resolvedPath, {recursive: true});
  return {path: resolvedPath};
}

export async function browse(input: FolderSuggestionsListPayload): Promise<FolderSuggestionsListResult> {
  const {query} = input;
  const queryPath = query.trim().length > 0 ? resolveProjectPath(query.trim()) : homedir();

  return {
    homePath: normalizePathForDisplay(homedir()),
    query,
    queryPath: normalizePathForDisplay(queryPath),
    queryPathType: await readFolderPathType(queryPath),
    suggestions: await searchFolders(query),
  };
}
