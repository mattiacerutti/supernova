import type {Reference} from "@earendil-works/chord";
import {method, remote} from "@earendil-works/chord";
import type {GetSettingsResult} from "@supernova/contracts/services/settings/procedures";
import {GetSettingsPayload} from "@supernova/contracts/services/settings/procedures";
import {json, serverHost} from "@supernova/contracts/lib/protocol";

export const SettingsService = remote("supernova.service.settings", {
  version: 5,
  params: {},
  hostAddress: serverHost,
  methods: {
    get: method(GetSettingsPayload, json<GetSettingsResult>()),
  },
});

export type SettingsService = Reference<typeof SettingsService>;
