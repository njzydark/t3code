export type LivingAvatarShape =
  | "pebble"
  | "squircle"
  | "circle"
  | "cloud"
  | "droplet"
  | "capsule"
  | "hexagon"
  | "star";

export type LivingAvatarPaletteId =
  | "cobalt"
  | "coral"
  | "emerald"
  | "violet"
  | "rose"
  | "amber"
  | "teal"
  | "indigo"
  | "ink"
  | "cream";

export type LivingAvatarState =
  | "idle"
  | "thinking"
  | "working"
  | "alert"
  | "notify"
  | "done"
  | "error"
  | "sleep";

export type LivingAvatarBudgetTier = "hero" | "standard" | "micro";

export type LivingAvatarIdleBehavior = "breathe" | "settle";

export interface LivingAvatarPalette {
  readonly id: LivingAvatarPaletteId;
  readonly light: string;
  readonly base: string;
  readonly deep: string;
  readonly eye: string;
  readonly rim: string;
}

export interface LivingAvatarPoint {
  readonly x: number;
  readonly y: number;
}

export interface LivingAvatarEyeFrame {
  readonly mode: "pill" | "arc";
  readonly cx: number;
  readonly cy: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rx: number;
  readonly shineX: number;
  readonly shineY: number;
  readonly shineOpacity: number;
  readonly arcPath: string;
}

export interface LivingAvatarFxFrame {
  readonly alertRingRadius: number;
  readonly alertRingOpacity: number;
  readonly notifyRingRadius: number;
  readonly notifyRingOpacity: number;
  readonly innerGlowOpacity: number;
  readonly orbitOpacity: number;
  readonly orbitDots: readonly [LivingAvatarPoint, LivingAvatarPoint, LivingAvatarPoint];
  readonly doneSparksOpacity: number;
  readonly spark1Transform: string;
  readonly spark2Transform: string;
  readonly spark3Cx: number;
  readonly spark3Cy: number;
  readonly zzzOpacity: number;
  readonly zzzX: number;
  readonly zzzY: number;
}

export interface LivingAvatarFrame {
  readonly bodyPath: string;
  readonly bodyTransform: string;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly tiltDeg: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly gradFx: number;
  readonly gradFy: number;
  readonly gradCx: number;
  readonly gradCy: number;
  readonly glossCx: number;
  readonly glossCy: number;
  readonly shadowRx: number;
  readonly shadowOpacity: number;
  readonly eyeL: LivingAvatarEyeFrame;
  readonly eyeR: LivingAvatarEyeFrame;
  readonly fx: LivingAvatarFxFrame;
  readonly settled: boolean;
}

export interface LivingAvatarEngineOptions {
  readonly shape?: LivingAvatarShape;
  readonly state?: LivingAvatarState;
  readonly seed?: string | number;
  readonly sampleCount?: number;
  readonly showAura?: boolean;
  readonly reducedMotion?: boolean;
  readonly idleBehavior?: LivingAvatarIdleBehavior;
  readonly nowSec?: number;
}
