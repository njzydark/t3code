import {
  getLivingAvatarPalette,
  hashSeedToUint32,
  LIVING_AVATAR_PALETTE_IDS,
  LIVING_AVATAR_SHAPES,
  type LivingAvatarShape,
  type LivingAvatarState,
} from "@t3tools/bot-avatar";
import type {
  BotAvatar,
  BotBloubAvatar,
  BotLivingAvatar,
  BotLivingPalette,
  BotWinkfoldAvatar,
  BotWinkfoldPalette,
  BotWinkfoldShape,
  BotWinkfoldVariant,
} from "@t3tools/contracts";

export type BotAvatarVisualState = LivingAvatarState;

export const BOT_LIVING_SHAPES = LIVING_AVATAR_SHAPES;

const primaryShapes = BOT_LIVING_SHAPES.filter((shape) => shape !== "squircle" && shape !== "star");
const shapeVariants: readonly (readonly LivingAvatarShape[])[] = [
  ["tiltedSquare", "squircle"],
  ["spark", "star"],
];

export function livingShapeOptions(avatar: BotLivingAvatar) {
  const { shape } = unpackLivingShape(avatar);
  const variants = shapeVariants.find((group) => group.includes(shape));
  const primary = { choices: primaryShapes, selected: variants?.[0] ?? shape };
  return variants ? [primary, { choices: variants, selected: shape }] : [primary];
}

export const BOT_LIVING_PALETTES: ReadonlyArray<BotLivingPalette> = LIVING_AVATAR_PALETTE_IDS;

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

export interface ResolvedLivingAvatarInput {
  readonly shape: LivingAvatarShape;
  readonly palette: BotLivingPalette;
  readonly seed: string;
}

export interface ResolvedWinkfoldAvatarInput {
  readonly variant: BotWinkfoldVariant;
  readonly name: string;
  readonly avatar?: string;
  readonly shape: BotWinkfoldShape;
  readonly colors?: BotWinkfoldPalette | ReadonlyArray<string>;
  readonly src?: string;
}

function parseHexRgb(hex: string): readonly [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = Number.parseInt(cleaned[0]! + cleaned[0]!, 16);
    const g = Number.parseInt(cleaned[1]! + cleaned[1]!, 16);
    const b = Number.parseInt(cleaned[2]! + cleaned[2]!, 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  if (cleaned.length === 6) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  return null;
}

function closestLivingPaletteForHex(hex: string, fallbackSeed: string): BotLivingPalette {
  const target = parseHexRgb(hex);
  if (!target) {
    const index = hashSeedToUint32(fallbackSeed) % BOT_LIVING_PALETTES.length;
    return BOT_LIVING_PALETTES[index] ?? "cobalt";
  }
  let bestId: BotLivingPalette = "cobalt";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const id of BOT_LIVING_PALETTES) {
    const rgb = parseHexRgb(getLivingAvatarPalette(id).base);
    if (!rgb) continue;
    const dr = target[0] - rgb[0];
    const dg = target[1] - rgb[1];
    const db = target[2] - rgb[2];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestId = id;
    }
  }
  return bestId;
}

function mapLegacyBloubShape(shape: BotBloubAvatar["shape"]): BotLivingAvatar["shape"] {
  switch (shape) {
    case "circle":
      return "circle";
    case "squircle":
      return "squircle";
    case "cloud":
      return "cloud";
    case "capsule":
      return "capsule";
    case "hexagon":
      return "hexagon";
    case "teardrop":
      return "droplet";
    case "diamond":
      return "star";
    case "triangle":
      return "pebble";
  }
}

type Variant = Exclude<LivingAvatarShape, BotLivingAvatar["shape"]>;
const baseShape = {
  tiltedSquare: "squircle",
  spark: "star",
  clover: "cloud",
  flower: "cloud",
  triangle: "pebble",
  pentagon: "hexagon",
  burst: "star",
} as const satisfies Record<Variant, BotLivingAvatar["shape"]>;
const isVariant = (shape: string): shape is Variant => Object.hasOwn(baseShape, shape);

// Older servers reject unknown shapes and strip extra fields. Qualify the
// opaque seed, checking the payload so ordinary names stay untouched.
function qualifySeed(shape: Variant, seed: string) {
  const payload = `${shape}:${seed}`;
  return `t3:living:v1:${hashSeedToUint32(payload).toString(36)}:${payload}`;
}

function unpackLivingShape(avatar: BotLivingAvatar) {
  const match = /^t3:living:v1:[a-z0-9]+:([a-zA-Z]+):(.+)$/s.exec(avatar.seed);
  const variant = match?.[1];
  const seed = match?.[2];
  if (variant && seed && isVariant(variant) && qualifySeed(variant, seed) === avatar.seed) {
    // An old editor may have picked a different base without changing the seed.
    return { shape: baseShape[variant] === avatar.shape ? variant : avatar.shape, seed };
  }
  return { shape: avatar.shape, seed: avatar.seed };
}

export function withLivingShape(
  avatar: BotLivingAvatar,
  shape: LivingAvatarShape,
): BotLivingAvatar {
  const { seed } = unpackLivingShape(avatar);
  return isVariant(shape)
    ? { ...avatar, shape: baseShape[shape], seed: qualifySeed(shape, seed) }
    : { ...avatar, shape, seed };
}

export function shuffleLivingAvatar(avatar: BotLivingAvatar, seed: string): BotLivingAvatar {
  const hash = hashSeedToUint32(seed);
  const current = livingShapeOptions(avatar)[0]!.selected;
  const shapes = primaryShapes.filter((shape) => shape !== current);
  const palettes = BOT_LIVING_PALETTES.filter((palette) => palette !== avatar.palette);
  return withLivingShape(
    {
      ...avatar,
      palette: palettes[hash % palettes.length]!,
      seed,
    },
    shapes[(hash >>> 16) % shapes.length]!,
  );
}

export function resolveLivingAvatarInput(
  avatar: BotAvatar,
  fallbackSeed?: string,
): ResolvedLivingAvatarInput {
  if (avatar.kind === "living") {
    const { shape, seed } = unpackLivingShape(avatar);
    return {
      shape,
      palette: avatar.palette,
      seed: seed || fallbackSeed || "t3-bot",
    };
  }
  if (avatar.kind === "bloub") {
    const seed = `${avatar.shape}:${avatar.expression}:${avatar.color}`;
    return {
      shape: mapLegacyBloubShape(avatar.shape),
      palette: closestLivingPaletteForHex(avatar.color, seed),
      seed,
    };
  }
  if (avatar.kind === "winkfold") {
    const seed = avatar.seed || fallbackSeed || "t3-bot";
    const shape: BotLivingAvatar["shape"] =
      avatar.shape === "circle"
        ? "circle"
        : avatar.shape === "squircle" || avatar.shape === "square"
          ? "squircle"
          : "pebble";
    const paletteIndex = hashSeedToUint32(seed) % BOT_LIVING_PALETTES.length;
    return {
      shape,
      palette: BOT_LIVING_PALETTES[paletteIndex] ?? "cobalt",
      seed,
    };
  }
  const seed = fallbackSeed || avatar.assetPath || "t3-bot";
  const paletteIndex = hashSeedToUint32(seed) % BOT_LIVING_PALETTES.length;
  return {
    shape: "pebble",
    palette: BOT_LIVING_PALETTES[paletteIndex] ?? "cobalt",
    seed,
  };
}

export function toEditableLivingAvatar(
  avatar: BotAvatar | undefined,
  fallbackSeed = "t3-bot",
): BotLivingAvatar {
  if (avatar?.kind === "living") return avatar;
  if (avatar) {
    const resolved = resolveLivingAvatarInput(avatar, fallbackSeed);
    return withLivingShape(
      { kind: "living", shape: "pebble", palette: resolved.palette, seed: resolved.seed },
      resolved.shape,
    );
  }
  return {
    kind: "living",
    shape: "pebble",
    palette: "cobalt",
    seed: fallbackSeed,
  };
}

/**
 * Normalizes any BotAvatar union variant (living, winkfold, legacy bloub, or custom asset) into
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
  if (avatar.kind === "living") {
    return {
      variant: "bloom",
      name: unpackLivingShape(avatar).seed || fallbackName || "t3-bot",
      shape: avatar.shape === "squircle" ? "squircle" : "circle",
      colors: [getLivingAvatarPalette(avatar.palette).base],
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
  if (avatar?.kind === "living") {
    return {
      kind: "winkfold",
      variant: "bloom",
      seed: unpackLivingShape(avatar).seed || fallbackSeed,
      avatarId: "bloom/peeking",
      shape: avatar.shape === "squircle" ? "squircle" : "circle",
      palette: null,
    };
  }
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
