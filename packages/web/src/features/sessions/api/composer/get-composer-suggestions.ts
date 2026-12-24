import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {useWatch} from "@earendil-works/chord/react";
import {skipToken, useQuery} from "@tanstack/react-query";
import {WorkspaceDirectoryService, WorkspaceFilesService} from "@supernova/contracts/services/workspace/services";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {clientSlashCommandSuggestions, type ClientSlashCommandActions} from "@/features/sessions/lib/composer/editor/client-slash-commands";
import {filterSkills} from "@/features/sessions/lib/composer/editor/composer-suggestions";
import type {ComposerSuggestionItem, ComposerSuggestionMatch} from "@/features/sessions/types/composer-suggestion";
import {useObject} from "@/runtime/hooks/use-object";
import {useRuntime} from "@/runtime/hooks/use-runtime";
import {withReference} from "@/runtime/references";

export function useComposerSuggestions(cwd: string, match: ComposerSuggestionMatch | null, actions: ClientSlashCommandActions = {}) {
  const runtime = useRuntime();
  const directory = useObject(WorkspaceDirectoryService, cwd ? {path: cwd} : undefined);
  const skills = useWatch(directory?.skills);
  const query = match?.kind === "file" ? match.query : null;
  const files = useQuery({
    queryKey: sessionKeys.composerFiles(cwd, query),
    queryFn: cwd && query !== null ? () => withReference(runtime.host.get(WorkspaceFilesService, {path: cwd}, context), (files) => files.search({query}, context)) : skipToken,
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === cwd ? previous : undefined),
    select: (result): ComposerSuggestionItem[] => result.items.map(({path, title, subtitle}) => ({id: path, kind: "file", path, subtitle, title})),
  });

  switch (match?.kind) {
    case "file":
      return {items: files.data, error: files.error};
    case "skill":
      return {items: skills && filterSkills(skills, match.query)};
    case "slash":
      return {items: clientSlashCommandSuggestions({actions, query: match.query})};
    default:
      return {items: []};
  }
}
