import {
  resolveWinkfoldAvatarInput,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import type { BotAvatar as BotAvatarConfig } from "@t3tools/contracts";
import { renderAvatarSvg } from "@winkfold/avatars/core";
import { useEffect, useState } from "react";
import { Animated, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { useControlTheme } from "../../components/ui/useControlTheme";

interface BotAvatarProps {
  readonly avatar: BotAvatarConfig;
  readonly state?: BotAvatarVisualState;
  readonly size?: number;
}

export function BotAvatar({ avatar, state = "idle", size = 32 }: BotAvatarProps) {
  const { colors } = useControlTheme();
  const [pulse] = useState(() => new Animated.Value(1));
  const shouldPulse = state === "thinking" || state === "alert";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives a lightweight native-driver opacity pulse only while the bot is actively working or awaiting input
  useEffect(() => {
    if (!shouldPulse) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.4, duration: 750, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 750, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(1);
    };
  }, [pulse, shouldPulse]);

  const resolved = resolveWinkfoldAvatarInput(avatar);
  // Mobile renders static SVG frames via @winkfold/avatars/core to avoid GPU/bridge redraw overhead.
  const xml = renderAvatarSvg({
    ...(resolved.avatar !== undefined ? { avatar: resolved.avatar } : {}),
    ...(resolved.colors !== undefined ? { colors: resolved.colors } : {}),
    motion: "off",
    name: resolved.name,
    shape: resolved.shape,
    size,
    title: false,
    variant: resolved.variant,
  });

  const badgeColor =
    state === "alert"
      ? "#f59e0b"
      : state === "thinking"
        ? "#3b82f6"
        : state === "done"
          ? "#22c55e"
          : state === "notify"
            ? "#3b82f6"
            : null;
  const dotSize = Math.max(7, Math.round(size * 0.28));
  const ringBorderColor = colors["--color-card"] ?? "#ffffff";

  return (
    <View style={{ width: size, height: size, position: "relative" }}>
      <SvgXml height={size} width={size} xml={xml} />
      {badgeColor ? (
        <Animated.View
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
            backgroundColor: badgeColor,
            borderWidth: 2,
            borderColor: ringBorderColor,
            opacity: shouldPulse ? pulse : 1,
          }}
        />
      ) : null}
    </View>
  );
}
