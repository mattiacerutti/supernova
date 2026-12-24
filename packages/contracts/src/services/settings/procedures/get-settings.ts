import {obj, opt, type Static, str} from "@earendil-works/chord";
import {ModelDefaults} from "@supernova/contracts/services/settings/schemas";

export const GetSettingsPayload = obj({
  /** Absent: global configuration only, whatever the server's working directory. */
  projectPath: opt(str({min: 1})),
});

export const GetSettingsResult = obj({modelDefaults: ModelDefaults});

export type GetSettingsPayload = Static<typeof GetSettingsPayload>;
export type GetSettingsResult = Static<typeof GetSettingsResult>;
