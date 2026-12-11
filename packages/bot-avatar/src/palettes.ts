import type { LivingAvatarPalette, LivingAvatarPaletteId } from "./types.ts";

export const LIVING_AVATAR_PALETTES: ReadonlyArray<LivingAvatarPalette> = [
  {
    id: "cobalt",
    light: "#7dd3fc",
    base: "#2563eb",
    deep: "#1e3a8a",
    eye: "#ffffff",
    rim: "#bae6fd",
  },
  {
    id: "coral",
    light: "#fdba74",
    base: "#f97316",
    deep: "#9a3412",
    eye: "#ffffff",
    rim: "#fed7aa",
  },
  {
    id: "emerald",
    light: "#6ee7b7",
    base: "#10b981",
    deep: "#065f46",
    eye: "#ffffff",
    rim: "#a7f3d0",
  },
  {
    id: "violet",
    light: "#d8b4fe",
    base: "#8b5cf6",
    deep: "#4c1d95",
    eye: "#ffffff",
    rim: "#e9d5ff",
  },
  {
    id: "rose",
    light: "#fda4af",
    base: "#f43f5e",
    deep: "#881337",
    eye: "#ffffff",
    rim: "#fecdd3",
  },
  {
    id: "amber",
    light: "#fde68a",
    base: "#f59e0b",
    deep: "#92400e",
    eye: "#1f2937",
    rim: "#fef3c7",
  },
  {
    id: "teal",
    light: "#5eead4",
    base: "#0d9488",
    deep: "#115e59",
    eye: "#ffffff",
    rim: "#99f6e4",
  },
  {
    id: "indigo",
    light: "#a5b4fc",
    base: "#4f46e5",
    deep: "#312e81",
    eye: "#ffffff",
    rim: "#c7d2fe",
  },
  {
    id: "ink",
    light: "#64748b",
    base: "#293548",
    deep: "#0f172a",
    eye: "#f8fafc",
    rim: "#94a3b8",
  },
  {
    id: "cream",
    light: "#f8fafc",
    base: "#dce4ef",
    deep: "#8b9bb4",
    eye: "#0f172a",
    rim: "#ffffff",
  },
];

export const LIVING_AVATAR_PALETTE_IDS: ReadonlyArray<LivingAvatarPaletteId> =
  LIVING_AVATAR_PALETTES.map((palette) => palette.id);

export const LIVING_AVATAR_SVG_COLORS = {
  gloss: "#FFFFFF",
  shine: "#FFFFFF",
  shadow: "rgba(0,0,0,0.22)",
  lightPaletteInnerEdge: "rgba(15,23,42,0.16)",
  sparkGold: "#FBBF24",
  sparkWhite: "#FFFFFF",
  alertStroke: "#F59E0B",
  errorStroke: "#EF4444",
} as const;

const PALETTE_BY_ID = new Map<string, LivingAvatarPalette>(
  LIVING_AVATAR_PALETTES.map((palette) => [palette.id, palette] as const),
);

export function getLivingAvatarPalette(id: string | undefined): LivingAvatarPalette {
  if (id !== undefined) {
    const matched = PALETTE_BY_ID.get(id);
    if (matched) return matched;
  }
  return LIVING_AVATAR_PALETTES[0]!;
}

export function hashSeedToUint32(seed: string | number): number {
  if (typeof seed === "number" && Number.isFinite(seed)) {
    const scaled = Math.imul(Math.floor(seed * 1000) ^ 0x9e3779b9, 0x85ebca6b);
    return (scaled ^ (scaled >>> 13)) >>> 0;
  }
  const text = String(seed);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function hashSeedToPhase(seed: string | number): number {
  return (hashSeedToUint32(seed) % 10_000) / 1000;
}
