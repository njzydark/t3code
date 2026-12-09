import {
  resolveWinkfoldAvatarInput,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import type { BotAvatar as BotAvatarConfig } from "@t3tools/contracts";
import { renderAvatarSvg } from "@winkfold/avatars/core";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

interface BotAvatarProps {
  readonly avatar: BotAvatarConfig;
  readonly state?: BotAvatarVisualState;
  readonly size?: number;
}

export function BotAvatar({ avatar, state = "idle", size = 32 }: BotAvatarProps) {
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
      ? "#ef4444"
      : state === "done"
        ? "#22c55e"
        : state === "notify"
          ? "#3b82f6"
          : null;
  const dotSize = Math.max(7, Math.round(size * 0.28));

  return (
    <View style={{ width: size, height: size, position: "relative" }}>
      <SvgXml height={size} width={size} xml={xml} />
      {badgeColor ? (
        <View
          style={{
            position: "absolute",
            right: -1,
            bottom: -1,
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
            backgroundColor: badgeColor,
            borderWidth: 2,
            borderColor: "#ffffff",
          }}
        />
      ) : null}
    </View>
  );
}
