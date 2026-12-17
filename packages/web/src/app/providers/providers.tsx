import {PluginError} from "@earendil-works/chord";
import {HostProvider} from "@earendil-works/chord/react";
import {MutationCache, QueryCache, QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {useState} from "react";
import {TooltipProvider} from "@/components/ui/tooltip";
import {syncSessions} from "@/features/sessions/api/sessions-sync";
import {follow} from "@/runtime/references";
import {useWorkspacePanelStore} from "@/features/workspace/stores/workspace-panel-store";
import {workspaceKeys} from "@/features/workspace/api/query-keys";
import {useMountEffect} from "@/hooks/use-mount-effect";
import type {RuntimeClient} from "@/runtime/client";
import RuntimeProvider from "@/runtime/provider";

interface AppProvidersProps {
  readonly children: React.ReactNode;
  readonly runtime: RuntimeClient;
}

function connectApp(runtime: RuntimeClient, queryClient: QueryClient): () => void {
  const stopSessions = syncSessions(runtime, () => void queryClient.invalidateQueries({queryKey: workspaceKeys.all}));
  const stopPanels = follow(runtime.sessions.view, ({closed}) => {
    if (!closed) return;
    const {layouts, closeTab, forgetLayout} = useWorkspacePanelStore.getState();
    if (closed.deleted) forgetLayout(closed.sessionId);
    else for (const tab of layouts[closed.sessionId]?.tabs ?? []) if (tab.kind === "terminal") closeTab(closed.sessionId, tab.id);
  });
  let disconnected = false;
  const stopConnection = runtime.onConnectionChange((state) => {
    if (state !== "connected") disconnected = true;
    if (state !== "connected" || !disconnected) return;
    disconnected = false;
    void queryClient.invalidateQueries();
  });
  return () => {
    stopPanels();
    stopSessions();
    stopConnection();
  };
}

export default function AppProviders(props: AppProvidersProps) {
  const {children, runtime} = props;
  const [queryClient] = useState(() => {
    const log = (error: Error) => console.error(`[runtime] ${error instanceof PluginError ? error.code : error.name}: ${error.message}`);
    return new QueryClient({queryCache: new QueryCache({onError: log}), mutationCache: new MutationCache({onError: log})});
  });

  useMountEffect(() => connectApp(runtime, queryClient));

  return (
    <RuntimeProvider runtime={runtime}>
      <HostProvider host={runtime.host}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>{children}</TooltipProvider>
        </QueryClientProvider>
      </HostProvider>
    </RuntimeProvider>
  );
}
