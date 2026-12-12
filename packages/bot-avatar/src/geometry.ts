import type { LivingAvatarBudgetTier, LivingAvatarShape } from "./types.ts";

export const LIVING_AVATAR_SHAPES: ReadonlyArray<LivingAvatarShape> = [
  "tiltedSquare",
  "spark",
  "clover",
  "flower",
  "triangle",
  "pentagon",
  "burst",
  "pebble",
  "circle",
  "cloud",
  "droplet",
  "capsule",
  "hexagon",
  "squircle",
  "star",
];

export const DEFAULT_POLAR_SAMPLE_COUNT = 48;

const TWO_PI = Math.PI * 2;
const BASE_RADIUS = 46;

export function resolveBudgetTier(size: number): LivingAvatarBudgetTier {
  if (size >= 40) return "hero";
  if (size >= 22) return "standard";
  return "micro";
}

export function sampleCountForTier(
  tier: LivingAvatarBudgetTier,
  shape?: LivingAvatarShape,
): number {
  // Keep all twelve tips equally spaced even at small sizes.
  if (shape === "burst") return DEFAULT_POLAR_SAMPLE_COUNT;
  switch (tier) {
    case "hero":
      return 48;
    case "standard":
      return 32;
    case "micro":
      return 24;
  }
}

export function shapeRadius(shape: LivingAvatarShape, theta: number): number {
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  switch (shape) {
    case "circle":
      return BASE_RADIUS;
    case "pebble":
      return (
        BASE_RADIUS *
        (0.985 +
          0.042 * Math.sin(theta - 0.3) +
          0.032 * Math.cos(2 * theta + 0.4) +
          0.018 * Math.sin(3 * theta))
      );
    case "squircle": {
      const n = 4.2;
      const denom = Math.pow(Math.pow(Math.abs(c), n) + Math.pow(Math.abs(s), n), 1 / n);
      return (BASE_RADIUS * 0.965) / Math.max(denom, 0.001);
    }
    case "cloud":
      return BASE_RADIUS * (0.935 + 0.105 * Math.cos(6 * theta - Math.PI / 2));
    case "droplet": {
      const up = Math.max(0, -s);
      const topPinch = 1 + 0.135 * Math.pow(up, 3.0) - 0.11 * Math.pow(Math.abs(c), 2) * up;
      const bottomPlump = 1 + 0.075 * Math.max(0, s);
      return BASE_RADIUS * 0.925 * topPinch * bottomPlump;
    }
    case "capsule": {
      const rx = 0.88;
      const ry = 1.04;
      const n = 3.4;
      const denom = Math.pow(Math.pow(Math.abs(c / rx), n) + Math.pow(Math.abs(s / ry), n), 1 / n);
      return (BASE_RADIUS * 0.97) / Math.max(denom, 0.001);
    }
    case "hexagon": {
      const third = Math.PI / 3;
      const sixth = Math.PI / 6;
      const sector = ((((theta + sixth) % third) + third) % third) - sixth;
      const hex = Math.cos(sixth) / Math.cos(sector);
      return BASE_RADIUS * (1.02 * (0.72 * hex + 0.28));
    }
    case "tiltedSquare": {
      const turn = theta + Math.PI / 9;
      return 40.6 / Math.pow(Math.cos(turn) ** 6 + Math.sin(turn) ** 6, 1 / 6);
    }
    case "spark":
      return 31 + 16 * Math.pow(Math.cos(2 * theta), 6);
    case "clover":
      return 46.2 - 11.5 * Math.cos(4 * theta);
    case "flower":
      return 41 + 6 * Math.cos(8 * theta);
    case "triangle":
      return 40.3 + 8.3 * Math.cos(3 * (theta + Math.PI / 2));
    case "pentagon": {
      const half = Math.PI / 5;
      const sector = ((theta + Math.PI / 2 + TWO_PI) % (2 * half)) - half;
      return 7 + 33 / Math.cos(sector);
    }
    case "burst":
      return 31 + 16 * Math.pow(Math.cos(6 * theta), 4);
    case "star":
      return BASE_RADIUS * (0.91 + 0.135 * Math.cos(5 * (theta + Math.PI / 2)));
  }
}

const RADII_CACHE = new Map<string, Float32Array>();
const STATIC_PATH_CACHE = new Map<string, string>();

export function sampleShapeRadii(
  shape: LivingAvatarShape,
  sampleCount: number = DEFAULT_POLAR_SAMPLE_COUNT,
): Float32Array {
  const key = `${shape}:${sampleCount}`;
  const cached = RADII_CACHE.get(key);
  if (cached) return cached;

  const radii = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    radii[i] = shapeRadius(shape, (i / sampleCount) * TWO_PI);
  }
  RADII_CACHE.set(key, radii);
  return radii;
}

export function radiiToClosedBezierPath(
  radii: ArrayLike<number>,
  cx: number,
  cy: number,
  wobbleAmp: number,
  wobblePhase: number,
  scaleX: number,
  scaleY: number,
): string {
  const count = radii.length;
  if (count === 0) return "";

  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * TWO_PI;
    const wobble = wobbleAmp !== 0 ? wobbleAmp * Math.sin(3 * angle + wobblePhase) : 0;
    const r = (radii[i] ?? BASE_RADIUS) + wobble;
    xs[i] = cx + Math.cos(angle) * r * scaleX;
    ys[i] = cy + Math.sin(angle) * r * scaleY;
  }

  let path = `M ${xs[0]!.toFixed(2)} ${ys[0]!.toFixed(2)}`;
  const tension = 1 / 6;
  for (let i = 0; i < count; i += 1) {
    const i0 = (i - 1 + count) % count;
    const i1 = i;
    const i2 = (i + 1) % count;
    const i3 = (i + 2) % count;

    const p0x = xs[i0]!;
    const p0y = ys[i0]!;
    const p1x = xs[i1]!;
    const p1y = ys[i1]!;
    const p2x = xs[i2]!;
    const p2y = ys[i2]!;
    const p3x = xs[i3]!;
    const p3y = ys[i3]!;

    const cp1x = p1x + (p2x - p0x) * tension;
    const cp1y = p1y + (p2y - p0y) * tension;
    const cp2x = p2x - (p3x - p1x) * tension;
    const cp2y = p2y - (p3y - p1y) * tension;
    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2x.toFixed(2)} ${p2y.toFixed(2)}`;
  }

  return `${path} Z`;
}

export function getStaticShapePath(
  shape: LivingAvatarShape,
  sampleCount: number = DEFAULT_POLAR_SAMPLE_COUNT,
): string {
  const key = `${shape}:${sampleCount}`;
  const cached = STATIC_PATH_CACHE.get(key);
  if (cached) return cached;

  const radii = sampleShapeRadii(shape, sampleCount);
  const path = radiiToClosedBezierPath(radii, 50, 50, 0, 0, 1, 1);
  STATIC_PATH_CACHE.set(key, path);
  return path;
}
