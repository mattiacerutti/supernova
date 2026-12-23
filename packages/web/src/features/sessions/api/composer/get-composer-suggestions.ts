import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {queryOptions, useQuery} from "@tanstack/react-query";
import {WorkspaceDirectoryService, WorkspaceFilesService} from "@supernova/contracts/services/workspace/services";
import type {ComposerSuggestionItem, ComposerSuggestionMatch} from "@/features/sessions/types/composer-suggestion";
import {clientSlashCommandSuggestions} from "@/features/sessions/lib/composer/editor/client-slash-commands";
import {filterComposerSuggestions} from "@/features/sessions/lib/composer/editor/composer-suggestions";
import type {ClientSlashCommandActions} from "@/features/sessions/lib/composer/editor/client-slash-commands";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {withReference} from "@/runtime/references";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useComposerSuggestions(projectPath: string, match: ComposerSuggestionMatch | null, input: {readonly slashCommandActions?: ClientSlashCommandActions} = {}) {
  const runtime = useRuntime();
  const resources = useQuery({
    ...queryOptions({
      queryKey: sessionKeys.composerResources(projectPath),
      enabled: !!projectPath,
      staleTime: Infinity,
      gcTime: Infinity,
      queryFn: () => withReference(runtime.host.get(WorkspaceDirectoryService, {path: projectPath}, context), (directory) => directory.skills(context)),
    }),
    select: (result): ComposerSuggestionItem[] => {
      if (!match || match.kind === "file") return [];
      const items = filterComposerSuggestions(result.items, match.kind, match.query);
      return match.kind === "slash" ? [...clientSlashCommandSuggestions({actions: input.slashCommandActions ?? {}, query: match.query}), ...items] : items;
    },
  });
  const files = useQuery({
    ...queryOptions({
      queryKey: sessionKeys.composerFiles(projectPath, match?.kind === "file" ? match.query : null),
      enabled: !!projectPath && match?.kind === "file",
      placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey[2] === projectPath ? previousData : undefined),
      queryFn: () => withReference(runtime.host.get(WorkspaceFilesService, {path: projectPath}, context), (files) => files.search({query: match?.query ?? ""}, context)),
    }),
    select: (result): ComposerSuggestionItem[] => result.items.map((item) => ({id: item.path, kind: "file", path: item.path, subtitle: item.subtitle, title: item.title})),
  });
  return match?.kind === "file" ? files : resources;
}
