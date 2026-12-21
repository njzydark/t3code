import { useGT } from "gt-react-native";
import { useId, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { FormSheet, ScreenStack, type HeaderBarButtonItem } from "react-native-screens";
import { useResolveClassNames } from "uniwind";

import { nativeHeaderScrollEdgeEffects } from "../../native/StackHeader";
import { formSheetDetents } from "../../native/sheet-surface";
import { NativeHeader, NativeScreen } from "../../native/ThemedScreenStack";
import type { AppSymbolName } from "./AppSymbol";
import { SheetOpenContext } from "./SheetOpenContext";

const HEADER_SCROLL_EDGE_EFFECTS = nativeHeaderScrollEdgeEffects(Platform.OS, Platform.Version);

function iosIconName(icon: AppSymbolName): string {
  return typeof icon === "string" ? icon : icon.ios;
}

export type { SheetHeaderAction, SheetProps } from "./Sheet.types";
import type { SheetProps } from "./Sheet.types";

/** Native presentation. Scrollable children use automatic insets beneath the iOS header. */
export function Sheet(props: SheetProps) {
  const gt = useGT();
  const containerStyle = useResolveClassNames("bg-sheet");
  const screenId = useId();
  const [internalOpen, setInternalOpen] = useState(true);
  const dismissedRef = useRef(false);
  const effectiveOpen = props.isOpen !== undefined ? props.isOpen && internalOpen : internalOpen;
  const close = () => {
    if (!props.dismissDisabled) setInternalOpen(false);
  };
  const handleDismiss = () => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    props.onClose();
  };
  const headerLeftBarButtonItems: HeaderBarButtonItem[] | undefined =
    props.headerActions && props.headerActions.length > 0
      ? props.headerActions.map((action, index) => ({
          type: "button",
          icon: { name: iosIconName(action.icon), type: "sfSymbol" },
          accessibilityLabel: action.accessibilityLabel,
          identifier: `app-sheet-action-${screenId}-${index}`,
          disabled: action.disabled,
          onPress: action.onPress,
        }))
      : undefined;

  return (
    <FormSheet
      isOpen={effectiveOpen}
      detents={formSheetDetents(0.5, 0.9)}
      prefersGrabberVisible
      preventNativeDismiss={props.dismissDisabled}
      // The header holds the close button, so the Duo needs no rail inside this sheet.
      prefersHorizontalBars
      nativeContainerStyle={containerStyle}
      onDismiss={handleDismiss}
      onNativeDismiss={handleDismiss}
    >
      {/* Flex children are not bounded by the FormSheet host, so pin to its edges. */}
      <View collapsable={false} className="absolute inset-0 bg-sheet">
        <ScreenStack style={{ flex: 1 }}>
          <NativeScreen
            activityState={2}
            enabled
            isNativeStack
            screenId={`app-sheet-${screenId}`}
            scrollEdgeEffects={HEADER_SCROLL_EDGE_EFFECTS}
            className="flex-1 bg-sheet"
          >
            <SheetOpenContext value={effectiveOpen}>{props.children}</SheetOpenContext>
            <NativeHeader
              backgroundColor="rgba(0,0,0,0)"
              tintColorClassName="accent-foreground"
              hideBackButton
              hideShadow={props.title.length === 0}
              title={props.title}
              titleColorClassName="accent-foreground"
              titleFontSize={18}
              titleFontWeight="800"
              translucent
              headerLeftBarButtonItems={headerLeftBarButtonItems}
              headerRightBarButtonItems={[
                {
                  type: "button",
                  icon: { name: "xmark", type: "sfSymbol" },
                  accessibilityLabel:
                    props.title.length > 0 ? gt`Close ${{ title: props.title }}` : gt`Close`,
                  identifier: `app-sheet-close-${screenId}`,
                  disabled: props.dismissDisabled,
                  onPress: close,
                },
              ]}
            />
          </NativeScreen>
        </ScreenStack>
      </View>
    </FormSheet>
  );
}
