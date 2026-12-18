import {create} from "zustand";
import {defaultSettingsSectionId} from "@/features/settings/pages/settings-sections";
import type {SettingsSectionId} from "@/features/settings/pages/settings-sections";

/** The platforms' settings shortcut: ⌘, on macOS, Ctrl+, elsewhere. */
export const SETTINGS_HOTKEY = "Mod+,";

interface SettingsDialogState {
  readonly open: boolean;
  readonly sectionId: SettingsSectionId;
  readonly closeSettings: () => void;
  readonly openSettings: () => void;
  readonly showSection: (sectionId: SettingsSectionId) => void;
  readonly toggleSettings: () => void;
}

// The section is kept on close, so the closing animation keeps showing it and the next open returns to it.
export const useSettingsDialogStore = create<SettingsDialogState>()((set) => ({
  open: false,
  sectionId: defaultSettingsSectionId,
  closeSettings: () => set({open: false}),
  openSettings: () => set({open: true}),
  showSection: (sectionId) => set({sectionId}),
  toggleSettings: () => set((state) => ({open: !state.open})),
}));
