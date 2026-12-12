import { DEFAULT_BOT_AVATAR } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { BotRowMotion, createBotListMotion } from "./botListMotion";
import { BotAvatar } from "./BotAvatar";

const running = vi.hoisted(() => new Set<object>());
const native = vi.hoisted(() => new Set<object>());
vi.mock("react-native", () => ({
  View: "div",
  StyleSheet: {},
  useAnimatedValue: () => ({ setValue() {}, interpolate() {} }),
  Animated: {
    View: () => null,
    timing(value: object, options: { useNativeDriver: boolean }) {
      expect(options.useNativeDriver).toBe(true);
      return {
        start: () => native.add(value),
        stop: () => native.delete(value),
      };
    },
    loop: (animation: object) => animation,
  },
}));
vi.mock("../../lib/appState", () => ({
  isAppActive: () => true,
  readReduceMotionEnabled: () => false,
  subscribeAppState: () => () => {},
  subscribeReduceMotion: () => () => {},
}));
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

it("keeps the chat header static and stops native motion on retained list rows before opening a chat", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const list = createBotListMotion();
  const row = list.bots.createRow();
  const layout = (y: number, height: number) =>
    ({ nativeEvent: { layout: { y, height } } }) as LayoutChangeEvent;
  list.onLayout(layout(0, 300));
  list.bots.onLayout(layout(100, 500));
  row.onLayout(layout(240, 60));
  const render = (state: "idle" | "working" | "done") =>
    act(() =>
      root.render(
        <>
          <BotAvatar avatar={DEFAULT_BOT_AVATAR} size={32} state={state} animated={false} />
          <BotRowMotion value={row.observe}>
            <BotAvatar avatar={DEFAULT_BOT_AVATAR} size={48} state={state} />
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
            />
          </BotRowMotion>
        </>,
      ),
    );

  render("working");
  list.setActive(true);
  expect(native.size).toBe(0);
  const scroll = (y: number) =>
    list.onScroll({
      nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 300 } },
    } as NativeSyntheticEvent<NativeScrollEvent>);
  scroll(100);
  expect(native.size).toBe(1);
  expect(running.size).toBe(0);
  scroll(400);
  expect(native.size).toBe(0);
  scroll(100);
  list.setActive(false);
  expect(native.size).toBe(0);
  render("done");
  render("idle");
  expect(native.size).toBe(0);
  expect(running.size).toBe(0);
  list.setActive(true);
  expect(native.size).toBe(1);
  act(() => root.render(null));
  list.setActive(false);
  list.setActive(true);
  expect(native.size).toBe(0);
});
