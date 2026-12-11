import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { CompactBrandTitle } from "../../components/CompactBrandTitle";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { mobileWorkspaceModeAtom, useSetMobileWorkspaceMode } from "../../state/bots";

/**
 * Brand header with a PC-style dropdown menu to switch between T3 Code and T3 Bot.
 */
export function WorkspaceBrandModeSwitcher(props: {
  readonly allowFontScaling?: boolean;
  readonly accessibilityLabel?: string;
  readonly fit?: boolean;
}) {
  const gt = useGT();
  const mode = useAtomValue(mobileWorkspaceModeAtom);
  const setMode = useSetMobileWorkspaceMode();
  const { scale } = useAndroidControlSizing();

  return (
    <Menu
      actions={[
        {
          id: "code",
          title: "T3 Code",
          state: mode === "code" ? "on" : "off",
        },
        {
          id: "bot",
          title: gt`T3 Bot`,
          state: mode === "bot" ? "on" : "off",
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        const next = nativeEvent.event;
        if (next === "code" || next === "bot") {
          setMode(next);
        }
      }}
      style={{ alignSelf: "flex-start", flexShrink: 1 }}
    >
      <Pressable
        accessibilityHint={gt`Switch between T3 Code and T3 Bot`}
        accessibilityLabel={
          props.accessibilityLabel ??
          (mode === "bot" ? gt`T3 Bot, switch workspace` : gt`T3 Code, switch workspace`)
        }
        accessibilityRole="button"
        className="flex-row items-center self-start"
      >
        <CompactBrandTitle
          accessibilityLabel={props.accessibilityLabel}
          allowFontScaling={props.allowFontScaling}
          mode={mode}
          trailing={
            <SymbolView
              name="chevron.down"
              size={Math.round(11 * scale)}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
              weight="semibold"
            />
          }
        />
      </Pressable>
    </Menu>
  );
}
