import type {Registry} from "@earendil-works/pi-durable";
import {Harness} from "@earendil-works/pi-durable";
import {vi} from "vitest";
import type {createPiTestRuntime} from "@tests/support/test-runtime";

/** A new session and the Durable harness its host opened, for tests that hold, close or extend the engine itself. */
export async function createSessionWithHarness(pi: Awaited<ReturnType<typeof createPiTestRuntime>>) {
  const opened = vi.spyOn(Harness, "open");
  try {
    const {info} = await pi.createSession();
    const harness = (await opened.mock.results[0]!.value) as Harness;
    const registry = opened.mock.calls[0]![1].registry as Registry;
    return {sessionId: info.id, harness, registry};
  } finally {
    opened.mockRestore();
  }
}
