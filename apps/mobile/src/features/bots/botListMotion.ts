import { createContext } from "react";

type Play = () => () => void;
export const BotRowMotion = createContext<((play: Play) => () => void) | null>(null);

export function createBotListMotion() {
  let active = false;
  let visible = new Set<string>();
  const observers = new Set<() => void>();
  const update = () => {
    for (const observer of observers) observer();
  };

  return {
    observe(key: string, play: Play) {
      let stop: (() => void) | undefined;
      const sync = () => {
        if (active && visible.has(key)) {
          stop ??= play();
        } else {
          stop?.();
          stop = undefined;
        }
      };
      observers.add(sync);
      sync();
      return () => {
        observers.delete(sync);
        stop?.();
      };
    },
    onViewableItemsChanged({ viewableItems }: { viewableItems: readonly { key: string }[] }) {
      visible = new Set(viewableItems.map((item) => item.key));
      update();
    },
    setActive(next: boolean) {
      if (active === next) return;
      active = next;
      update();
    },
  };
}
