import { createContext } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

type Play = () => () => void;
export const BotRowMotion = createContext<((play: Play) => () => void) | null>(null);

export function createBotListMotion() {
  let active = false;
  let top = 0;
  let height = 0;
  const observers = new Set<() => void>();
  const update = () => {
    for (const observer of observers) observer();
  };

  function section() {
    let offset: number | undefined;
    return {
      onLayout(event: LayoutChangeEvent) {
        offset = event.nativeEvent.layout.y;
        update();
      },
      createRow() {
        const rowObservers = new Set<() => void>();
        let center: number | undefined;
        return {
          onLayout(event: LayoutChangeEvent) {
            const layout = event.nativeEvent.layout;
            center = layout.y + layout.height / 2;
            for (const observer of rowObservers) observer();
          },
          observe(play: Play) {
            let stop: (() => void) | undefined;
            const sync = () => {
              const y = offset !== undefined && center !== undefined ? offset + center : -Infinity;
              if (active && y >= top && y < top + height) {
                stop ??= play();
              } else {
                stop?.();
                stop = undefined;
              }
            };
            rowObservers.add(sync);
            observers.add(sync);
            sync();
            return () => {
              rowObservers.delete(sync);
              observers.delete(sync);
              stop?.();
            };
          },
        };
      },
    };
  }

  return {
    bots: section(),
    groups: section(),
    onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
      top = nativeEvent.contentOffset.y;
      height = nativeEvent.layoutMeasurement.height;
      update();
    },
    onLayout(event: LayoutChangeEvent) {
      height = event.nativeEvent.layout.height;
      update();
    },
    setActive(next: boolean) {
      if (active === next) return;
      active = next;
      update();
    },
  };
}
