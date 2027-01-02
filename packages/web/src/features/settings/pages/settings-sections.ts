import type {ComponentType} from "react";
import type {IconName} from "@/components/ui/icon";
import AppearanceSection from "@/features/settings/pages/appearance-section";
import ChatSection from "@/features/settings/pages/chat-section";
import GeneralSection from "@/features/settings/pages/general-section";
import ProvidersSection from "@/features/settings/pages/providers-section";

export type SettingsSectionId = "appearance" | "chat" | "general" | "providers";

interface SettingsSection {
  Component: ComponentType;
  icon: IconName;
  id: SettingsSectionId;
  label: string;
}

export const settingsSections: readonly SettingsSection[] = [
  {
    Component: GeneralSection,
    icon: "settings",
    id: "general",
    label: "General",
  },
  {
    Component: AppearanceSection,
    icon: "palette",
    id: "appearance",
    label: "Appearance",
  },
  {
    Component: ChatSection,
    icon: "session",
    id: "chat",
    label: "Chat",
  },
  {
    Component: ProvidersSection,
    icon: "server",
    id: "providers",
    label: "Providers",
  },
];

export const defaultSettingsSectionId: SettingsSectionId = "general";

export function getSettingsSection(sectionId: string): SettingsSection {
  const section = settingsSections.find((candidate) => candidate.id === sectionId);
  if (!section) throw new Error(`Unknown settings section: ${sectionId}`);
  return section;
}
