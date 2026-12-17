import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {useInfiniteQuery} from "@tanstack/react-query";
import {sessionKeys} from "@/features/sessions/api/query-keys";
import {useRuntime} from "@/runtime/hooks/use-runtime";

export function useReadArchive(sessionId: string) {
  const runtime = useRuntime();
  return useInfiniteQuery({
    queryKey: sessionKeys.archiveHistory(sessionId),
    queryFn: ({pageParam}) => runtime.sessions.readArchive({sessionId, ...(pageParam ? {edge: pageParam} : {})}, context),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => (page.remaining ? page.items[0]?.id : undefined),
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}
