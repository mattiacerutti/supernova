import Button from "@/components/ui/button";
import {SettingsGroup, SettingsRow} from "@/features/settings/components/settings-group";
import {useUpdateExtensions} from "@/features/settings/api/extensions/update-extensions";
import UpdateCheckButton from "@/features/updates/components/update-check-button";
import {showToast} from "@/lib/toast";

export default function GeneralSection() {
  const updateExtensionsMutation = useUpdateExtensions();

  const handleUpdateExtensions = (): void => {
    updateExtensionsMutation.mutate(undefined, {
      onError: (error) => showToast("Couldn't update extensions", error.message),
      onSuccess: () => showToast("Extensions updated", "Your installed extensions are on their latest versions."),
    });
  };

  return (
    <>
      <SettingsGroup title="Extensions">
        <SettingsRow
          control={
            <Button className="w-auto shrink-0 px-3 py-1.5 text-xs" disabled={updateExtensionsMutation.isPending} onClick={handleUpdateExtensions} size="sm" variant="filled">
              {updateExtensionsMutation.isPending ? "Updating..." : "Update"}
            </Button>
          }
          description="Get the latest versions of your installed extensions."
          title="Update extensions"
        />
      </SettingsGroup>

      {window.desktopApi && (
        <SettingsGroup title="About">
          <SettingsRow control={<UpdateCheckButton />} description={window.desktopApi.appVersion} title="Version" />
        </SettingsGroup>
      )}
    </>
  );
}
