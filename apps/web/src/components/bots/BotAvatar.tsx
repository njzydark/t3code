import {
  resolveWinkfoldAvatarInput,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import type { BotAvatar as BotAvatarConfig, BotProfile } from "@t3tools/contracts";
import Avatar, {
  AvatarGroup,
  type AvatarGroupItem,
  type AvatarMotion,
  type ProfileReaction,
} from "@winkfold/avatars";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";

interface BotAvatarProps {
  readonly avatar: BotAvatarConfig;
  readonly state?: BotAvatarVisualState;
  readonly size?: number;
  readonly className?: string;
  readonly interactive?: boolean;
  readonly motion?: AvatarMotion;
}

const DONE_CELEBRATION_MS = 1_800;

export function BotAvatar({
  avatar,
  state = "idle",
  size = 28,
  className,
  interactive,
  motion,
}: BotAvatarProps) {
  const [prevState, setPrevState] = useState<BotAvatarVisualState>(state);
  const [celebratingDone, setCelebratingDone] = useState(false);

  if (prevState !== state) {
    setPrevState(state);
    if (prevState === "thinking" && state === "idle") {
      setCelebratingDone(true);
    } else if (state !== "idle") {
      setCelebratingDone(false);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brief celebration timer when a bot finishes working
  useEffect(() => {
    if (!celebratingDone) return;
    const timer = window.setTimeout(() => {
      setCelebratingDone(false);
    }, DONE_CELEBRATION_MS);
    return () => window.clearTimeout(timer);
  }, [celebratingDone]);

  const effectiveState: BotAvatarVisualState = state === "idle" && celebratingDone ? "done" : state;
  const resolved = resolveWinkfoldAvatarInput(avatar);
  const resolvedMotion: AvatarMotion =
    motion ??
    (effectiveState === "thinking" || effectiveState === "done" || effectiveState === "alert"
      ? "always"
      : "hover");
  const resolvedInteractive = interactive ?? (motion !== "off" && size >= 24);
  const reaction: ProfileReaction | null =
    effectiveState === "thinking" ? "curious" : effectiveState === "done" ? "delight" : null;

  const badgeDotClass =
    effectiveState === "alert"
      ? "bg-warning motion-safe:animate-status-pulse"
      : effectiveState === "thinking"
        ? "bg-info motion-safe:animate-status-pulse"
        : effectiveState === "done"
          ? "bg-success"
          : effectiveState === "notify"
            ? "bg-primary"
            : null;
  const activeRingClass =
    effectiveState === "thinking"
      ? "ring-1 ring-info/40"
      : effectiveState === "alert"
        ? "ring-1 ring-warning/50"
        : effectiveState === "done"
          ? "ring-1 ring-success/45"
          : null;
  const shapeRadiusClass =
    resolved.shape === "square"
      ? "rounded-sm"
      : resolved.shape === "squircle"
        ? "rounded-lg"
        : "rounded-full";
  const dotSize = Math.max(6, Math.round(size * 0.28));

  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center transition-shadow",
        activeRingClass && shapeRadiusClass,
        activeRingClass,
        className,
      )}
      style={{ width: size, height: size }}
    >
      <Avatar
        {...(resolved.avatar !== undefined ? { avatar: resolved.avatar } : {})}
        {...(resolved.colors !== undefined ? { colors: resolved.colors } : {})}
        interactive={resolvedInteractive}
        motion={resolvedMotion}
        name={resolved.name}
        reaction={reaction}
        shape={resolved.shape}
        size={size}
        {...(resolved.src !== undefined ? { src: resolved.src } : {})}
        title={false}
        variant={resolved.variant}
      />
      {badgeDotClass ? (
        <span
          className={cn(
            "pointer-events-none absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-background",
            badgeDotClass,
          )}
          style={{ width: dotSize, height: dotSize }}
        />
      ) : null}
    </span>
  );
}

export function BotAvatarGroup({
  members,
  size = 24,
  max = 4,
  overlap,
  ringColor = "var(--background)",
  ringWidth = 2,
  interactive = false,
  motion = "off",
  className,
}: {
  readonly members: ReadonlyArray<Pick<BotProfile, "name" | "avatar">>;
  readonly size?: number;
  readonly max?: number;
  readonly overlap?: number;
  readonly ringColor?: string;
  readonly ringWidth?: number;
  readonly interactive?: boolean;
  readonly motion?: AvatarMotion;
  readonly className?: string;
}) {
  const items: ReadonlyArray<AvatarGroupItem> = members.map((member) => {
    const resolved = resolveWinkfoldAvatarInput(member.avatar, member.name);
    return {
      name: resolved.name,
      variant: resolved.variant,
      ...(resolved.avatar !== undefined ? { avatar: resolved.avatar } : {}),
      ...(resolved.colors !== undefined ? { colors: resolved.colors } : {}),
      ...(resolved.src !== undefined ? { src: resolved.src } : {}),
      title: false,
    };
  });

  return (
    <AvatarGroup
      {...(className !== undefined ? { className } : {})}
      interactive={interactive}
      max={max}
      motion={motion}
      names={items}
      {...(overlap !== undefined ? { overlap } : {})}
      ringColor={ringColor}
      ringWidth={ringWidth}
      shape="circle"
      size={size}
    />
  );
}
