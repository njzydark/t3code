export {
  DEFAULT_POLAR_SAMPLE_COUNT,
  getStaticShapePath,
  LIVING_AVATAR_SHAPES,
  radiiToClosedBezierPath,
  resolveBudgetTier,
  sampleCountForTier,
  sampleShapeRadii,
  shapeRadius,
} from "./geometry.ts";
export {
  getLivingAvatarPalette,
  hashSeedToPhase,
  hashSeedToUint32,
  LIVING_AVATAR_PALETTE_IDS,
  LIVING_AVATAR_PALETTES,
  LIVING_AVATAR_SVG_COLORS,
} from "./palettes.ts";
export { LivingAvatarEngine, sampleStaticLivingFrame } from "./engine.ts";
export { SecondOrderSpring } from "./spring.ts";
export type {
  LivingAvatarBudgetTier,
  LivingAvatarEngineOptions,
  LivingAvatarEyeFrame,
  LivingAvatarFrame,
  LivingAvatarFxFrame,
  LivingAvatarIdleBehavior,
  LivingAvatarPalette,
  LivingAvatarPaletteId,
  LivingAvatarPoint,
  LivingAvatarShape,
  LivingAvatarState,
} from "./types.ts";
