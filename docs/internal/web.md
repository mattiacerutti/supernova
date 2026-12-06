# Web

Conventions for `packages/web` that lint cannot check. ESLint enforces the rest: feature boundaries, folder and file names, component shape, `useEffect`, `forwardRef`, manual memoization, query-key literals, and arbitrary Tailwind sizes.

## Structure

Feature-first, following [bulletproof-react](https://github.com/alan2207/bulletproof-react); check it before inventing a home for something. `src/` holds `api/` (app-wide server access), `app/` (bootstrap, routing, composition), `components/` (`layouts/` for shells, `ui/` for design-system primitives), `config/`, `features/`, `hooks/`, `lib/`, `runtime/` (server connection), and `stores/` (app-wide client state).

A feature owns a screen or a panel a user would name. Layout regions (sidebar, titlebar) and app-wide state are not features; they live in `app/` and `stores/`. Inside a feature:

- `api/`: one file per server operation, with its hook and reusable query-options builder. Transport imports stay here; keys go in `query-keys.ts`.
- `components/`: UI grouped by region (`composer/`, `timeline/`).
- `hooks/`: React behavior other than server access.
- `lib/`: domain logic whose output stands on its own. Render-input helpers stay with their component.
- `pages/`: route components and what only they compose.
- `stores/`: feature-scoped client state. Server commands belong in `api/`.
- `types/`: shared domain nouns. Props and function options stay with their owner, even when exported.

A helper used by one feature goes in that feature's `lib/`, even if it looks generic; it moves to `src/lib/` when a second feature needs it. Likewise, `components/ui` holds only primitives that make sense in any feature. Folder and file structure follows [Structure](../../AGENTS.md#structure-is-how-the-code-is-read); `components/ui` and `app/` stay flat.

## Components and hooks

- Default-export a component; compound components with named parts (`Menu`/`MenuItem`) use named exports. Handlers are `const handleX = () => {}` inside the body.
- Layouts are compound components with children and parts, not render-prop slots.
- Keep components focused, under roughly 250 lines. Split by extracting a part component or a behavior hook; reach for feature context instead of a growing prop list or a "controller" object.
- Hooks that hand back DOM handlers return one spreadable `…Props` object (`useInlineRename().inputProps`), not a list of callbacks. Don't write hooks that only re-export a store selector.
- React Compiler memoizes components. A manual `useMemo`/`useCallback` needs a lint exception naming why the compiler's output is not enough (identity a subscription depends on, a component the compiler skips).

## Server access

- Server-wide services are held for the page's life (`runtime.sessions`, `runtime.workspace`, …): get them with `useRuntime()`, or pass `RuntimeClient` into query-options builders. An object of one session or terminal is held where it is shown, with `useObject(Type, params)`; a screen that holds a server object only while mounted uses Chord's `useHold` and `useWatch`, and its release tells the server nobody follows it. A call made before a reference is live waits for it, so nothing waits for the connection before rendering. Pass `BACKGROUND_CONTEXT` as each call's context.
- A call returns its result or throws. Branch on declared codes with `failureOf(cause, XErrors.method)`, never on message strings; a `Record<CodeOf<…>, …>` keeps the handling exhaustive.
- Subscribed state starts `undefined`, which means loading, not empty. A reconnect delivers a fresh value. Hidden terminals stop receiving output.
- Invalidate parent keys from the feature's `xKeys`. Prefetch with `usePrefetchQuery`, or `queryClient.prefetchQuery` from an event handler; a prefetch nothing reads yet is dropped after the default `gcTime`, so lengthen it when the page may open much later.

## State

- UI-local state stays in the component; shared client state goes in a Zustand store, feature-scoped unless app-wide. Derive values rather than store them, including from a mutation's result.
- Store actions take data and change state. They don't take callbacks, navigate, or show toasts; a component reads the state and reacts.
- Live session state is read from the Chord objects that hold it, never copied into a store or React Query. Records come from the tab's `SessionsService` view, status and notices from `SessionStatusService` (read with `useWatched`, which re-renders only when the selected part changes), and a chat document from the session's one `ChatHistory`, which also keeps loaded history pages.
- Optimism (what the user did that the runtime does not show yet) lives in `session-optimism-store`, because one record shows in several places. Commands own their pending intent and reconcile it on success or failure. Apply optimism only in `lib/session-view`, so every place that shows a session agrees.
- React Query holds what is fetched on request: models, suggestions, workspace data.
- The sidebar grows each project's window from the tab's live session list; search is a paged request. Never load every session to filter or slice it.
- App-wide reactions (refresh after reconnect, workspace data after runs end) live in providers. Notices about a session's work stay with that session across route changes; composer and project failures are app-wide.

## Design

Dark, minimal, professional developer-tool aesthetic: flat and content-focused, with depth from layered neutral backgrounds and subtle white overlays rather than shadows. The palette is neutral, with no brand accent. Spacing is compact; major surfaces get soft, large rounding and interactive elements medium rounding. Avoid solid fill buttons without a clear product reason.

- Use primitives from `@/components/ui` before custom UI or raw HTML controls; fork one only when it can't be extended cleanly. Don't override a primitive's hover, color, spacing, or border unless asked.
- Multi-step dialogs share one shell with swapped content rather than closing one dialog and opening the next.
- Spacing, timing, hover, empty, loading, and open/close transitions are part of the feature.
