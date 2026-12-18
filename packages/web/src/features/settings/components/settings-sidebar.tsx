import Button from "@/components/ui/button";
import Icon from "@/components/ui/icon";
import {cn} from "@/lib/cn";
import {settingsSections} from "@/features/settings/pages/settings-sections";
import type {SettingsSectionId} from "@/features/settings/pages/settings-sections";

interface SettingsSidebarProps {
  readonly activeSectionId: SettingsSectionId;
  readonly onSelect: (sectionId: SettingsSectionId) => void;
}

export default function SettingsSidebar(props: SettingsSidebarProps) {
  const {activeSectionId, onSelect} = props;

  return (
    <aside className="flex h-full w-full shrink-0 flex-col md:w-60">
      {/* Level with the content's header row. The dialog's own title already names it for assistive technology. */}
      <p aria-hidden="true" className="flex h-12 shrink-0 items-center px-5 text-sm font-medium text-ink-strong">
        Settings
      </p>
      <nav aria-label="Settings sections" className="scroll-fade-y min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <ul className="space-y-0.5">
          {settingsSections.map((section) => {
            const isActive = section.id === activeSectionId;

            return (
              <li key={section.id}>
                <Button
                  aria-current={isActive ? "page" : undefined}
                  className={cn(isActive && "bg-overlay-hover")}
                  onClick={() => onSelect(section.id)}
                  size="sm"
                  variant="primary"
                >
                  <Icon name={section.icon} size="sm" />
                  <span>{section.label}</span>
                </Button>
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
