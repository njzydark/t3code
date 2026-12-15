import { WorkspaceBrandModeSwitcher } from "../../bots/WorkspaceBrandModeSwitcher";
import { WorkspaceConnectionTitle } from "../../home/WorkspaceConnectionTitle";

/** The title of a workspace list tab: the brand mode switcher and the connection status. */
export function WorkspaceBrandTitle(props: {
  readonly accessibilityLabel: string;
  readonly onOpenEnvironments: () => void;
}) {
  return (
    <WorkspaceConnectionTitle
      keepBrandVisible
      grow
      onPress={props.onOpenEnvironments}
      brand={
        <WorkspaceBrandModeSwitcher
          allowFontScaling={false}
          accessibilityLabel={props.accessibilityLabel}
          fit
        />
      }
    />
  );
}
