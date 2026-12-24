import {arr, type Static} from "@earendil-works/chord";
import {ModelDetails} from "@supernova/contracts/services/providers/schemas";

export const ListModelsResult = arr(ModelDetails);

export type ListModelsResult = Static<typeof ListModelsResult>;
