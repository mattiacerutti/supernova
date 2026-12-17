import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {useInfiniteQuery} from "@tanstack/react-query";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {useWatched} from "@/runtime/hooks/use-watched";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useListArchives(text: string, projectPath: string) {
  const runtime = useRuntime();
  const count = useWatched(runtime.sessions.view, (view) => view?.archivedCount ?? 0);
  return useInfiniteQuery({
    queryKey: sessionKeys.archiveList(text, projectPath, count),
    queryFn: ({pageParam}) => runtime.sessions.listArchives({text, limit: 30, ...(projectPath ? {projectPath} : {}), ...(pageParam ? {cursor: pageParam} : {})}, context),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
  });
}
