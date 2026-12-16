import { useRef, useState } from "react";
import { View } from "react-native";
import { FormSheet } from "react-native-screens";
import { useResolveClassNames } from "uniwind";
import { AppBar } from "./AppBar";
import { BottomSheetContext } from "./BottomSheetContext";
import { RoutedFormSheetContext } from "./RoutedFormSheetContext";
import { ScreenContent } from "./ScreenContent";
import { SheetOpenContext } from "./SheetOpenContext";
import type { SheetProps } from "./Sheet.types";
export type { SheetHeaderAction, SheetProps } from "./Sheet.types";

export function Sheet(props: SheetProps) {
  const containerStyle = useResolveClassNames("bg-header");
  const [internalOpen, setInternalOpen] = useState(true);
  const dismissedRef = useRef(false);
  const effectiveOpen = props.isOpen !== undefined ? props.isOpen && internalOpen : internalOpen;
  const handleDismiss = () => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    props.onClose();
  };
  return (
    <FormSheet
      isOpen={effectiveOpen}
      detents={[0.5, 0.9]}
      prefersGrabberVisible={false}
      preventNativeDismiss={props.dismissDisabled}
      nativeContainerStyle={containerStyle}
      onDismiss={handleDismiss}
      onNativeDismiss={handleDismiss}
    >
      <BottomSheetContext value>
        <RoutedFormSheetContext value={false}>
          {/* Android FormSheet does not bound flex children. */}
          <View collapsable={false} className="absolute inset-0 bg-header">
            <AppBar
              sheet
              title={props.title}
              actions={props.headerActions}
              onBack={props.dismissDisabled ? undefined : () => setInternalOpen(false)}
              hideBottomBorder
            />
            <ScreenContent>
              <SheetOpenContext value={effectiveOpen}>{props.children}</SheetOpenContext>
            </ScreenContent>
            <View
              pointerEvents="none"
              className="absolute top-1 h-1 w-8 self-center rounded-full bg-header-foreground/40"
            />
          </View>
        </RoutedFormSheetContext>
      </BottomSheetContext>
    </FormSheet>
  );
}
