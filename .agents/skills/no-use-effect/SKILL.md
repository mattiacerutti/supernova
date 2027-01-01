---
name: no-use-effect
description: Choose how to implement reactive behavior in Supernova’s React client when responding to changes in props, state or external systems, or resolving a useEffect lint error.
---

# Replacing useEffect

Start with the behavior the user should see. What makes it change? If an effect does several jobs, answer separately for each. Lint forbids importing `useEffect` in the web client. Moving the same dependencies to a mount callback can silently freeze their initial values.

## Find the trigger

| What should happen?                                 | Where to start                                                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Display a value computed from current inputs        | Derive it during render. Remove any state that only mirrors those inputs.                                                      |
| Perform an action because the user did something    | Call it in the event handler. A flag that another callback consumes and resets usually hides the real trigger.                 |
| Show server data                                    | Find the existing reader and follow [State](../../../docs/internal/web.md#state) before introducing a query or subscription.   |
| Start a fresh interaction when identity changes     | Key the smallest subtree whose entire local state should reset. Check what must survive the switch.                            |
| Attach to an external system while mounted          | Use the system’s React integration if available. Otherwise consider `useMountEffect` for setup and cleanup with stable inputs. |
| Measure the DOM before paint or set up an animation | Keep `useLayoutEffect` specific to that work.                                                                                  |

## Check the lifetime

For server data, imagine the screen stays open while another client changes the answer. Does this screen need to follow it? Trace the value from the wire through the feature’s `api/` to the component. Reuse an existing live view or request where it fits. If the wire only offers a snapshot and the screen needs live updates, resolve that mismatch at the [contract](../../../docs/internal/contracts.md#identity-and-data) before adding client refresh logic. Follow [Server access](../../../docs/internal/web.md#server-access) for holding and releasing references.

For external setup, list the values the callback captures. Can any change without an unmount? If so, a mount callback will keep using the old value. Look for an API that follows the changing input or move setup to a component whose lifetime matches the resource. Return cleanup for what that instance acquired.

Check the transition that distinguishes the choices. Switch identity while work is pending, change an input without remounting, or leave and return. Look for stale values, lost edits and duplicate listeners.
