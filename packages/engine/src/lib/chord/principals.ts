import type {Contract, Reference, TickName} from "@earendil-works/chord";
import {ChordError} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import type {Granted} from "@supernova/contracts/lib/ticks";

export function isOwner(principal: RuntimePrincipal | undefined): boolean {
  return principal?.kind === "owner";
}

export function forbidden(message: string): ChordError {
  return new ChordError({code: "forbidden", message});
}

export function expectGranted<C extends Contract, const T extends TickName<C>>(ref: Reference<C>, tick: T): Granted<C, T> {
  const granted = ref.granted as ReadonlySet<string>;
  if (!granted.has(tick)) throw forbidden(`Expected the ${tick} tick, got ${[...granted].join(", ") || "none"}.`);
  return ref as unknown as Granted<C, T>;
}
