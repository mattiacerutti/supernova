import type {Contract, CurrentTicks, Reference, TickName} from "@earendil-works/chord";

type GivenBy<C extends Contract, T extends TickName<C>> = CurrentTicks<C>[T]["gives"][number];
type AnyGiven<C extends Contract> = CurrentTicks<C>[TickName<C>]["gives"][number];

/** A reference whose binding granted tick `T`: its members are there, other ticks' are not. */
export type Granted<C extends Contract, T extends TickName<C>> = Omit<Reference<C>, AnyGiven<C>> & Required<Pick<Reference<C>, GivenBy<C, T> & keyof Reference<C>>>;
