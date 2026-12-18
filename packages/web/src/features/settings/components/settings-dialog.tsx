import {useHotkey} from "@tanstack/react-hotkeys";
import {useRef} from "react";
import Dialog from "@/components/ui/dialog";
import Icon from "@/components/ui/icon";
import IconButton from "@/components/ui/icon-button";
import SettingsSidebar from "@/features/settings/components/settings-sidebar";
import {getSettingsSection} from "@/features/settings/pages/settings-sections";
import {SETTINGS_HOTKEY, useSettingsDialogStore} from "@/features/settings/stores/settings-dialog-store";

export default function SettingsDialog() {
  const open = useSettingsDialogStore((state) => state.open);
  const sectionId = useSettingsDialogStore((state) => state.sectionId);
  const closeSettings = useSettingsDialogStore((state) => state.closeSettings);
  const showSection = useSettingsDialogStore((state) => state.showSection);
  const toggleSettings = useSettingsDialogStore((state) => state.toggleSettings);
  const contentRef = useRef<HTMLDivElement>(null);
  const section = getSettingsSection(sectionId);

  // Fires from the composer too, like the OS's own settings shortcut.
  useHotkey(SETTINGS_HOTKEY, toggleSettings);

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) closeSettings();
  };

  return (
    <Dialog
      bodyClassName="px-0"
      // Electron hit-tests the titlebar's drag strip above any z-index, so the dialog's top edge would move the window instead.
      className="h-full [-webkit-app-region:no-drag]"
      // Tall enough margins to clear the macOS window controls at the minimum window size.
      containerClassName="h-[min(calc(100svh-5rem),56rem)] w-[min(calc(100vw-3rem),72rem)]"
      hideHeader
      // The content, not the first section button, so opening from the keyboard draws no focus ring.
      initialFocus={contentRef}
      onOpenChange={handleOpenChange}
      open={open}
      title="Settings"
    >
      <div className="flex min-h-0 flex-1 select-text">
        <SettingsSidebar activeSectionId={section.id} onSelect={showSection} />
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-1.5 pl-5 pr-2 sm:pl-6">
            <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{section.label}</h1>
            <IconButton className="size-7" label="Close settings" onClick={closeSettings}>
              <Icon name="x" size="sm" />
            </IconButton>
          </header>
          <div className="scroll-fade-y min-h-0 flex-1 overflow-y-auto outline-none" ref={contentRef} tabIndex={-1}>
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-12 px-5 pb-12 pt-6 sm:px-6">
              <section.Component key={section.id} />
            </div>
          </div>
        </section>
      </div>
    </Dialog>
  );
}
