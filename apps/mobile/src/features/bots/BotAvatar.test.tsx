import { DEFAULT_BOT_AVATAR } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { BotAvatar } from "./BotAvatar";

const running = vi.hoisted(() => new Set<object>());
vi.mock("react-native", () => ({ View: "div" }));
vi.mock("../../components/ui/useControlTheme", () => ({ useControlTheme: () => ({ colors: {} }) }));
vi.mock("react-native-svg", () => ({
  default: () => null,
  SvgXml: () => null,
  Circle: "circle",
  ClipPath: "clipPath",
  Defs: "defs",
  Ellipse: "ellipse",
  G: "g",
  LinearGradient: "linearGradient",
  Path: "path",
  RadialGradient: "radialGradient",
  Rect: "rect",
  Stop: "stop",
  Text: "text",
}));
vi.mock("react-native-reanimated", async () => {
  const { useState } = await import("react");
  const animation = () => ({});
  return {
    default: { View: () => null },
    Easing: { inOut: animation, out: animation },
    withDelay: animation,
    withRepeat: animation,
    withSequence: animation,
    withSpring: animation,
    withTiming: animation,
    useAnimatedStyle: () => ({}),
    useSharedValue: () =>
      useState(() => ({
        set(value: unknown) {
          if (typeof value === "number") running.delete(this);
          else running.add(this);
        },
      }))[0],
    cancelAnimation: (value: object) => running.delete(value),
  };
});

it("keeps the mounted bot list and chat header free of animations across status updates", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const render = (animated: boolean, state: "idle" | "working" | "done") =>
    act(() =>
      root.render(
        <>
          <BotAvatar avatar={DEFAULT_BOT_AVATAR} size={48} animated={animated} />
          <BotAvatar avatar={DEFAULT_BOT_AVATAR} size={32} state={state} animated={animated} />
          <BotAvatar
            avatar={{
              kind: "winkfold",
              seed: "test",
              variant: "bloom",
              avatarId: null,
              shape: "circle",
              palette: null,
            }}
            state={state}
            animated={animated}
          />
        </>,
      ),
    );

  render(true, "idle");
  expect(running.size).toBeGreaterThan(0);
  render(false, "idle");
  expect(running.size).toBe(0);
  render(false, "working");
  expect(running.size).toBe(0);
  render(false, "done");
  expect(running.size).toBe(0);
});
