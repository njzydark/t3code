import type {
  NativeStackHeaderItem,
  NativeStackHeaderItemMenu,
} from "@react-navigation/native-stack";
import { mSource, msg } from "gt-react-native";

import type { AppBarMenuItem } from "../../../components/ui/AppBar.types";
import type { MessageResolver } from "../../../i18n/messages";
import { withNativeGlassHeaderItem } from "../native-glass-header-items";

type NativeHeaderMenuItems = NativeStackHeaderItemMenu["menu"]["items"];
type NativeHeaderIcon = NonNullable<Extract<NativeStackHeaderItem, { type: "button" }>["icon"]>;

function sfSymbolIcon(name: string): NativeHeaderIcon {
  return { type: "sfSymbol", name: name as never };
}

function toNativeHeaderMenuItems(items: ReadonlyArray<AppBarMenuItem>): NativeHeaderMenuItems {
  return items.map((item) =>
    "items" in item
      ? {
          type: "submenu" as const,
          label: item.title ?? "",
          items: toNativeHeaderMenuItems(item.items),
        }
      : {
          type: "action" as const,
          label: item.title,
          icon: item.icon ? sfSymbolIcon(item.icon) : undefined,
          description: item.subtitle,
          onPress: item.onPress,
          state: item.selected ? ("on" as const) : undefined,
        },
  );
}

/** The sidebar column's bar items, as native header items so the title can size around them. */
export function createWorkspaceListHeaderItems(input: {
  readonly botActions?: ReadonlyArray<{
    readonly icon: string;
    readonly accessibilityLabel: string;
    readonly onPress: () => void;
  }>;
  readonly filter: {
    readonly accessibilityLabel: string;
    readonly icon: string;
    readonly title: string;
    readonly items: ReadonlyArray<AppBarMenuItem>;
  };
  readonly onOpenSettings?: () => void;
  readonly resolve?: MessageResolver;
}): NativeStackHeaderItem[] {
  const resolve = input.resolve ?? mSource;
  return [
    ...(input.botActions?.map((action) =>
      withNativeGlassHeaderItem({
        type: "button",
        axisBehavior: "horizontalOnly",
        label: action.accessibilityLabel,
        accessibilityLabel: action.accessibilityLabel,
        icon: sfSymbolIcon(
          action.icon === "gearshape" && input.onOpenSettings
            ? "person.2.badge.gearshape"
            : action.icon,
        ),
        onPress: action.onPress,
      }),
    ) ?? [
      withNativeGlassHeaderItem({
        type: "menu",
        axisBehavior: "horizontalOnly",
        label: "",
        accessibilityLabel: input.filter.accessibilityLabel,
        icon: sfSymbolIcon(input.filter.icon),
        menu: {
          title: input.filter.title,
          items: toNativeHeaderMenuItems(input.filter.items),
        },
      }),
    ]),
    ...(input.onOpenSettings
      ? [
          withNativeGlassHeaderItem({
            type: "button",
            axisBehavior: "horizontalOnly",
            label: resolve(msg("Settings")),
            accessibilityLabel: resolve(msg("Open settings")),
            icon: sfSymbolIcon("gearshape"),
            onPress: input.onOpenSettings,
          }),
        ]
      : []),
  ];
}
