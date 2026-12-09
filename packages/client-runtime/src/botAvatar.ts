import type {
  BotAvatar,
  BotWinkfoldAvatar,
  BotWinkfoldPalette,
  BotWinkfoldShape,
  BotWinkfoldVariant,
} from "@t3tools/contracts";

export type BotAvatarVisualState = "idle" | "thinking" | "alert" | "notify" | "done";

export const BOT_WINKFOLD_VARIANTS: ReadonlyArray<BotWinkfoldVariant> = [
  "bloom",
  "profiles",
  "blocks",
  "doodles",
];

export const BOT_WINKFOLD_SHAPES: ReadonlyArray<BotWinkfoldShape> = [
  "auto",
  "circle",
  "squircle",
  "square",
];

export const BOT_WINKFOLD_PALETTES: ReadonlyArray<BotWinkfoldPalette> = [
  "vivid",
  "sunny",
  "pastel",
  "ocean",
  "candy",
  "editorial",
  "earth",
  "mono",
  "boring",
];

export interface ResolvedWinkfoldAvatarInput {
  readonly variant: BotWinkfoldVariant;
  readonly name: string;
  readonly avatar?: string;
  readonly shape: BotWinkfoldShape;
  readonly colors?: BotWinkfoldPalette | ReadonlyArray<string>;
  readonly src?: string;
}

/**
 * Normalizes any BotAvatar union variant (winkfold, legacy bloub, or custom asset) into
 * consistent @winkfold/avatars options shared across Web, Desktop, and Mobile.
 */
export function resolveWinkfoldAvatarInput(
  avatar: BotAvatar,
  fallbackName?: string,
): ResolvedWinkfoldAvatarInput {
  if (avatar.kind === "winkfold") {
    return {
      variant: avatar.variant,
      name: avatar.seed || fallbackName || "t3-bot",
      ...(avatar.avatarId ? { avatar: avatar.avatarId } : {}),
      shape: avatar.shape,
      ...(avatar.palette ? { colors: avatar.palette } : {}),
    };
  }
  if (avatar.kind === "asset") {
    return {
      variant: "blocks",
      name: fallbackName || avatar.assetPath,
      shape: "circle",
      src: avatar.assetPath,
    };
  }
  // Legacy Bloub avatars map deterministically onto Winkfold Bloom so existing bots get a soft rounded look.
  return {
    variant: "bloom",
    name: `${avatar.shape}:${avatar.expression}:${avatar.color}`,
    shape: avatar.shape === "squircle" ? "squircle" : "circle",
    colors: [avatar.color],
  };
}

export function toEditableWinkfoldAvatar(
  avatar: BotAvatar | undefined,
  fallbackSeed = "t3-bot",
): BotWinkfoldAvatar {
  if (avatar?.kind === "winkfold") return avatar;
  if (avatar?.kind === "bloub") {
    return {
      kind: "winkfold",
      variant: "bloom",
      seed: `${avatar.shape}:${avatar.expression}:${avatar.color}`,
      avatarId: null,
      shape: avatar.shape === "squircle" ? "squircle" : "circle",
      palette: null,
    };
  }
  return {
    kind: "winkfold",
    variant: "bloom",
    seed: fallbackSeed,
    avatarId: "bloom/peeking",
    shape: "circle",
    palette: null,
  };
}
