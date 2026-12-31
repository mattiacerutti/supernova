# Web

## Structure

A feature owns a screen or panel a user would name. The app owns the layout that brings features together. Ask what would move with the interaction if the layout changed. The sidebar can disappear and a session row still belongs to sessions.

Compose features in `src/app/`. A feature can use another feature's components and types. When it needs another feature's data, let that feature expose a component that understands the data. Keep shared code independent of features.

Follow the [tree conventions](../../AGENTS.md#structure-is-how-the-code-is-read) and the existing [feature-first layout](https://github.com/alan2207/bulletproof-react).

- Group `components/` by region. Keep render-specific helpers with the component. Routes and composition unique to them go in `pages/`. Shared shells belong in `src/components/layouts/`. Keep `src/components/ui/` flat and reserve it for general-purpose primitives.
- Keep React behavior in `hooks/` and independent domain logic in `lib/`. Move a helper to `src/lib/` when a second feature actually needs it. Put shared domain nouns in `types/`. Props and options stay with their owner, even when exported.
- Keep server operations, hooks for those operations, and transport imports in `api/`. Give an independent operation its own file. Keep commands together when they share a decision, such as Stop cancelling a send still waiting for a chat. Keep client state in `stores/` at the narrowest scope that shares it.

## Components and hooks

Aim for components under roughly 250 lines. Look for an interaction with its own lifetime, such as inline editing with focus, commit, and escape handling. If extracting it would mean passing through the parent's state and half a dozen callbacks, reconsider the split. Use feature context when intermediate components only relay values.

- Default-export a component. Use named exports for compound components. Compose layouts with children and named parts. Avoid render-prop slots.
- Define `handleX` handlers inside the component. A hook supplying DOM handlers returns one spreadable `…Props` object. Read a store selector directly when a hook would only re-export it.
- Use the [React skill](../../.agents/skills/no-use-effect/SKILL.md) to choose between deriving a value, handling an event, and synchronizing an external system.
- Rely on React Compiler for memoization. A manual `useMemo` or `useCallback` needs a lint exception explaining the specific identity requirement or compiler limitation.

## State

Ask who can change the value while the screen is open and what should survive leaving it.

| Source      | When to use it                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Chord       | Other actors can change the answer and the screen must follow it. A sidebar needs a live window because sessions can move into it. |
| React Query | The answer belongs to a particular request, such as a page of search results, suggestions, models, or workspace data.              |
| Component   | An interaction belongs to this part of the screen and can end when it disappears.                                                  |
| Zustand     | Client state must outlive a component or be shared across views. Scope it to the feature unless it spans the app.                  |

Derive values from their source, including mutation results. Keep store actions about data. A pure updater can compute attachments from the previous draft. Navigation, server commands, and toasts belong with the caller.

### Showing pending changes

Read live session records, status, and notices from their Chord views. Subscribe to the part that matters with `useWatched`. Keep the view and its loaded pages together. When the main conversation changes, keep the timeline mounted and bind its history to the new address. Ignore late pages from the old chat. Copying these values into a store or query cache creates a second version that can fall behind.

Keep pending intent separately. The command owns reconciliation. Apply intent once in the shared session view so every consumer sees the same result. If a rename fails, remove that pending title. Restoring a saved title could hide a newer rename from another client. When a command succeeds, its reply can precede the update that replaces the pending value. See [session publication](session-runtime.md#observation-and-publication).

Put app-wide reactions in providers, including refreshing data on reconnect and workspace queries when runs finish. Notices about session work stay with that session across route changes. Composer and project failures are app-wide.

## Server access

Choose the lifetime of a subscription deliberately. Server-wide services stay held for the page's life. Access them with `useRuntime()` or pass `RuntimeClient` to query builders. Hold a session or terminal with `useObject` where it's shown. For a screen-scoped reference use Chord's `useHold` and `useWatch`. Release tells the server when nobody follows it. Hidden terminals stop receiving output.

- For a one-off query, call the [contract](contracts.md#remote-contracts) directly and release the reference you acquired even if the request fails. The query can keep the result after release. Share reference handling across callers without creating a parallel client API.
- Render while connecting. A call waits for a live reference. Pass `BACKGROUND_CONTEXT`. Treat an initial `undefined` as loading. Reconnect delivers a fresh snapshot.
- Calls return or throw. Use `failureOf` with the method's [declared errors](contracts.md#errors). Map codes exhaustively with `Record<CodeOf<…>, …>`. Never branch on message text.
- Page or window large collections on the server. Never load all sessions to filter or slice them.
- Define keys in `query-keys.ts` and invalidate the affected parent key. Share a query-options builder between a view and its prefetch. Use `usePrefetchQuery` during rendering or `queryClient.prefetchQuery` from a handler. If the view may open much later, allow enough `gcTime` for the unused result to survive.

## Timeline reading position

A change outside the timeline can move text inside it. The composer and drawer report the space they occupy. The timeline owns scroll position and adjusts once, even when several elements resize together.

- **Following the end.** Keep the newest output above the composer and drawer in the frame their size changes. A correction one frame later still looks like a jump.
- **Reading earlier output.** Keep the same text at the same screen position while rows stream, fold, or load above it. A fixed `scrollTop` can show different text. Sending a message while scrolled up preserves the reader's place. If reverting removes that place beyond the new end, resume following.

Check both positions in the [timeline suite](../../packages/web/tests/timeline/). For resize changes, send several turns **after opening** the session before resizing. An observer that still sees the initial rows can pass on a preloaded transcript and lose the reader's place in later turns.

## Design

Keep the interface dark, flat, compact, and centered on the work. Use layered neutral backgrounds and subtle white overlays for depth. Avoid shadows, brand accents, and solid fill buttons without a clear product reason. Give major surfaces soft, large rounding and interactive elements medium rounding.

Use `@/components/ui` primitives before custom UI or raw HTML controls. Fork one only if it cannot be extended cleanly. Preserve its hover, color, spacing, and border unless asked to change them.

Keep one dialog shell through a multi-step flow and swap its content. Check timing, hover, empty and loading states, and opening and closing transitions together.
