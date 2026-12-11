import type { ReactNode } from "react";
import type { AppBarAction } from "./AppBar.types";

export type SheetHeaderAction = Pick<
  AppBarAction,
  "accessibilityLabel" | "disabled" | "icon" | "onPress"
>;

export interface SheetProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
  /** Controlled open flag so callers can animate dismissal and run follow-up actions in `onClose`. */
  readonly isOpen?: boolean;
  /** Optional header action buttons (leading on iOS, trailing on Android). */
  readonly headerActions?: ReadonlyArray<SheetHeaderAction>;
  /** Blocks the close button and the swipe, such as while a submit is in flight. */
  readonly dismissDisabled?: boolean;
}
