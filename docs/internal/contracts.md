# Contracts

A wire API is a commitment to callers that may be on another machine or an older build. Start with the call you want to make and the guarantee the caller needs when it returns.

## Remote contracts

Read the methods and observed state available to **one kind of caller** together. The receiver should make the operation obvious. A caller shouldn't need to know about a storage step, an intermediate representation, or a particular screen to understand an action.

Review the contract without the current client's helpers. Could another consumer discover the action and tell which object owns it? If the client has to regroup unrelated methods to make the API understandable, revisit the contract.

### Extending an interface

Look for an existing operation across the relevant facets before adding one. Compare the owner, inputs, result, failure behavior, and permissions.

- **Same action, small variation.** A named option can express a condition such as applying a title only when absent. Check the condition where the write happens. A choice used only by the server can stay on the native. It needn't become a client option.
- **A distinct concept.** When a group of operations makes more sense on another receiver, prefer exposing that interface directly on the wire. A caller should be able to discover it without regrouping methods in a client helper.
- **Different obligations.** If the caller must know which action produces a value, silently does nothing, or requires different authority, make those distinctions visible. Combining unrelated actions under one method with a nullable result can leave every caller guessing.

Choose the public interface independently of the server implementation. A meaningful domain boundary is enough to justify a separate Chord object, even with identical parameters, permissions and lifetimes. Several remote objects can share a feature, facet or native.

A distinct identity, subscription, lifetime or access boundary can also justify a separate object. Keep operations together when splitting them would obscure their relationship or make callers coordinate work the server should own. Account for the cost of acquiring and releasing references when it materially affects the caller.

### Identity and data

- The host owns the operation. Params identify the object for the lifetime of a reference. The payload supplies only what varies per call. A terminal's identity belongs on the reference. Its new size belongs on the resize request.
- Use a method for an action or a read on demand. Expose observed state when clients need to stay current as other actors change it. Decide whether success means acceptance, placement, or completion before choosing the result.
- Express valid combinations in the payload schema. Use closed argument objects and `map` for records. Chord rejects malformed arguments as `invalid/args`. Recheck mutable facts such as a target revision when applying a change.
- `json<T>()` provides a TypeScript type without runtime validation. This matters for results, replicated state, and values owned by pi-ai or pi-durable. Validate untrusted input at the boundary where it enters the system.

## Checking access

The person initiating an action and the principal executing it can differ. A browser can request Stop while a session is opening, before any chat exists. The server decides whether to cancel setup or forward Stop to a running chat. The main UI calls the catalog for that reason. A direct chat abort only stops the addressed conversation.

Expose a plain member only if every admitted holder may use it. Use ticks for privileges specific to a principal. Browsers act as `owner`, server workflows as `server`, and session hosts reporting to the server as `worker`.

The facet's `admit` grants the relevant tick and refuses other principals. Return all members, using a builder for ticked state. Narrow server references with `expectGranted` and browser references with `OwnerOf`. For an owner-only contract, omit ticks and reject other principals in the factory.

Verify grants and refusals through the real server host. A narrower TypeScript reference alone doesn't demonstrate what a remote caller can access.

## Errors

Use a stable `TaggedError` when the caller must branch. For example, a deliberate Stop before the server accepts a send requires silent draft restoration. Other failures may need a visible error. Never infer the distinction from message text.

Declare errors beside the contract by method using `satisfies Errors<typeof Service>`. Combine alternatives with `errorUnion`. Share a tag only when procedures mean the same failure. Plain errors cross as `internal` with their message. Log the cause at the facet edge and keep it off the wire.

## Compatibility

Use the `Service` suffix and `supernova.service.<name>` namespace to avoid local object collisions. Bump the contract's `version` for a breaking change, including renames and incompatible payloads. Consider an already-open client's next call or reconnect. Check the serving facet, consumers, and the behavior visible to older peers.

## Layout

Keep wire definitions in `packages/contracts` and runtime resources in the engine. Group services by domain, with reusable shapes in `schemas/` and operation-specific payloads, results, and errors in `procedures/`. Declare schemas and classes before derived types. Import across folders through the public package exports. Within a schema or procedure folder, import a sibling directly to avoid a cycle through its index.
