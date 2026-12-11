# Contracts

Conventions for `packages/contracts`, which holds environment-neutral schemas and Chord remote contracts. ESLint enforces the import layout and type-only pi-ai/pi-durable imports. TypeScript checks each service's `Errors` map against its methods.

## Layout

`src/services/<domain>` mirrors one agent-runtime feature and is named after it: `schemas/` for reusable domain schemas, `procedures/` for each operation's payload, result, and errors, and `services.ts` for its contracts. `src/lib` holds what every domain shares. In schema and procedure files, declare exported schemas and classes first, then exported interfaces and types. Each `schemas` and `procedures` folder has an `index.ts`, which is how other packages import them (`@supernova/contracts/services/<domain>/schemas`).

## Remote contracts

- One contract per agent-runtime feature (`SessionsService` for `features/sessions`), plus one for each thing a feature serves one object of (`TerminalService`). Members are named after the native's methods.
- Every remote contract's name ends in `Service`, and its Chord name is `supernova.service.<name>` (`supernova.service.chat`): the prefix keeps it apart from agent-runtime's local objects, which Chord refuses to serve under the same name.
- Each contract names its host: `serverHost` or `sessionHost`. Its params identify the object (`{}` for one the server offers once, `{terminalId}` for one per terminal), and payloads leave out what params already say.
- A contract whose holders differ by principal kind declares a tick per kind that needs members of its own: `owner` for browsers, `server` for the server's own workflows, `worker` for session hosts reporting on their session. Members every holder has are plain; the rest are given by a tick (`ticks: {owner: {gives: [...]}}`). The facet serves it with `admit`, granting the principal's tick or denying the rest, and returns every member, a ticked state member as a builder (`document: () => state.document`). The server narrows a reference with agent-runtime's `expectGranted(ref, "server")`; the browser holds only the owner tick (`OwnerOf<C>`). A contract only the owner holds has no ticks; its factory refuses other principals.
- Chord checks a call's arguments against the payload schema and refuses a bad one as `invalid/args`. Results and state are `json<T>()`: typed but unchecked. Argument objects must be closed, records are `map`, and a value pi-ai or pi-durable owns is `json<Type>()`.
- A breaking change to a member, payloads included, bumps the contract's `version`. A rename is a breaking change.

## Errors

Define a boundary error with `TaggedError("Tag")` only when a client branches on it; everything else is a plain `Error`, which Chord sends as `internal` with its message. The cause never crosses: the facet edge logs it. List a service's errors beside its contract, by method name (`export const ChatErrors = {undoCheckpoint: CheckpointNavigationError} satisfies Errors<typeof ChatService>`); several are one `errorUnion(A, B)`. Use distinct errors for distinct procedures unless they share a deliberate failure domain, and keep tags stable and descriptive (`AgentSessionCreateError`).

Contracts own no runtime resources: no filesystem, subprocess, or provider logic.
