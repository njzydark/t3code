import {
  DEFAULT_POLAR_SAMPLE_COUNT,
  radiiToClosedBezierPath,
  sampleShapeRadii,
} from "./geometry.ts";
import { hashSeedToPhase, hashSeedToUint32 } from "./palettes.ts";
import { SecondOrderSpring } from "./spring.ts";
import type {
  LivingAvatarEngineOptions,
  LivingAvatarEyeFrame,
  LivingAvatarFrame,
  LivingAvatarFxFrame,
  LivingAvatarIdleBehavior,
  LivingAvatarShape,
  LivingAvatarState,
} from "./types.ts";

const MORPH_STIFFNESS = 210;
const MORPH_DAMPING = 17;
const EYE_SPHERE_RADIUS = 23.5;

interface TargetPose {
  tYaw: number;
  tPitch: number;
  tEyeYaw: number;
  tEyePitch: number;
  tScaleY: number;
  tOffY: number;
  tOffX: number;
  tTilt: number;
  tOpen: number;
  tWide: number;
  tHappy: number;
  tSquint: number;
  tWinkR: number;
  wobbleAmp: number;
  wobbleSpeed: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createSeededRng(seed: string | number): () => number {
  let state = hashSeedToUint32(seed) || 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function computeEyeFrame(
  baseAngle: number,
  yawRad: number,
  pitchRad: number,
  eyeWide: number,
  eyeOpen: number,
  happyAmt: number,
  squintAmt: number,
  winkAmt: number,
): LivingAvatarEyeFrame {
  const angle = baseAngle + yawRad;
  const cosA = Math.cos(angle);
  const cx = 50 + Math.sin(angle) * EYE_SPHERE_RADIUS;
  const cy = 48.5 + Math.sin(pitchRad) * (EYE_SPHERE_RADIUS * 0.72) + (1 - cosA) * 1.5;
  const depthScale = Math.max(0.68, 0.72 + 0.28 * cosA);

  const isArcMode = Math.abs(happyAmt) > 0.35 || winkAmt > 0.45;
  const width = 8.4 * eyeWide * depthScale;
  const height = 12.2 * eyeWide * Math.max(0.08, eyeOpen) * (1 - squintAmt * 0.55);
  const rx = Math.min(width, height) / 2;

  const dir = happyAmt < -0.2 ? 1 : -1;
  const arcHalfW = width * 0.65;
  const arcH = dir * 4.4 * Math.min(1, Math.max(Math.abs(happyAmt), winkAmt));
  const arcBaseY = cy + (dir < 0 ? 1.5 : -1);
  const arcPath = `M ${(cx - arcHalfW).toFixed(2)} ${arcBaseY.toFixed(2)} Q ${cx.toFixed(2)} ${(cy + arcH * 1.4).toFixed(2)} ${(cx + arcHalfW).toFixed(2)} ${arcBaseY.toFixed(2)}`;

  return {
    mode: isArcMode ? "arc" : "pill",
    cx,
    cy,
    x: cx - width / 2,
    y: cy - height / 2,
    width,
    height,
    rx,
    shineX: cx - width * 0.18,
    shineY: cy - height * 0.22,
    shineOpacity: !isArcMode && height > 5.5 ? 0.26 : 0,
    arcPath,
  };
}

function computeFxFrame(
  state: LivingAvatarState,
  showAura: boolean,
  reducedMotion: boolean,
  t: number,
  elapsed: number,
): LivingAvatarFxFrame {
  let alertRingRadius = 40;
  let alertRingOpacity = 0;
  if (state === "alert" && showAura) {
    if (reducedMotion) {
      alertRingRadius = 42.5;
      alertRingOpacity = 0.45;
    } else {
      const p = (t * 0.85) % 1;
      alertRingRadius = 37 + p * 11;
      alertRingOpacity = (1 - p) * 0.55;
    }
  }

  let notifyRingRadius = 39;
  let notifyRingOpacity = 0;
  if (state === "notify" && showAura) {
    if (reducedMotion) {
      notifyRingRadius = 42;
      notifyRingOpacity = 0.42;
    } else {
      const p = (t * 0.65) % 1;
      notifyRingRadius = 36 + p * 10;
      notifyRingOpacity = Math.sin(p * Math.PI) * 0.5;
    }
  }

  let orbitOpacity = 0;
  let dot1 = { x: 94, y: 48 };
  let dot2 = { x: 28, y: 61 };
  let dot3 = { x: 28, y: 35 };
  if ((state === "thinking" || state === "working") && showAura) {
    orbitOpacity = 0.85;
    const speed = state === "working" ? 3.2 : 1.7;
    const baseAngle = reducedMotion ? 0.4 : t * speed;
    const orbitPoint = (phase: number) => ({
      x: 50 + Math.cos(baseAngle + phase) * 44,
      y: 50 + Math.sin(baseAngle + phase) * 15 - 2,
    });
    dot1 = orbitPoint(0);
    dot2 = orbitPoint(2.1);
    dot3 = orbitPoint(4.2);
  }

  let doneSparksOpacity = 0;
  let spark1Transform = "translate(83, 21) scale(1)";
  let spark2Transform = "translate(17, 26) scale(0.85)";
  let spark3Cx = 80;
  let spark3Cy = 75;
  if (state === "done" && showAura) {
    if (reducedMotion) {
      doneSparksOpacity = 0.82;
    } else {
      const pulse = Math.sin(Math.min(1, elapsed / 1.1) * Math.PI);
      const keep = 0.55 + 0.35 * Math.sin(t * 3.5);
      doneSparksOpacity = Math.max(pulse, keep) * 0.9;
      spark1Transform = `translate(83, 21) scale(${(0.85 + 0.25 * Math.sin(t * 4.5)).toFixed(2)})`;
      spark2Transform = `translate(17, 26) scale(${(0.75 + 0.25 * Math.cos(t * 4.2)).toFixed(2)})`;
      spark3Cx = 80;
      spark3Cy = 75 - 3 * Math.sin(t * 3.8);
    }
  }

  let zzzOpacity = 0;
  let zzzX = 74;
  let zzzY = 24;
  if (state === "sleep" && showAura) {
    if (reducedMotion) {
      zzzOpacity = 0.72;
      zzzX = 76;
      zzzY = 22;
    } else {
      const p = (t * 0.45) % 1;
      zzzOpacity = Math.sin(p * Math.PI) * 0.8;
      zzzX = 72 + p * 8;
      zzzY = 28 - p * 14;
    }
  }

  return {
    alertRingRadius,
    alertRingOpacity,
    notifyRingRadius,
    notifyRingOpacity,
    orbitOpacity,
    orbitDots: [dot1, dot2, dot3],
    doneSparksOpacity,
    spark1Transform,
    spark2Transform,
    spark3Cx,
    spark3Cy,
    zzzOpacity,
    zzzX,
    zzzY,
  };
}

export class LivingAvatarEngine {
  readonly sampleCount: number;
  private shape: LivingAvatarShape;
  private state: LivingAvatarState;
  private seedPhase: number;
  private nextRandom: () => number;
  private showAura: boolean;
  private reducedMotion: boolean;
  private idleBehavior: LivingAvatarIdleBehavior;

  private readonly radii: Float32Array;
  private readonly radiiV: Float32Array;

  private readonly yaw = new SecondOrderSpring(0, 120, 14);
  private readonly pitch = new SecondOrderSpring(0, 120, 14);
  // Higher stiffness lets eyes lead the head turn like an organic character.
  private readonly eyeYaw = new SecondOrderSpring(0, 260, 20);
  private readonly eyePitch = new SecondOrderSpring(0, 260, 20);
  private readonly scaleY = new SecondOrderSpring(1, 240, 15);
  private readonly offsetY = new SecondOrderSpring(0, 220, 16);
  private readonly offsetX = new SecondOrderSpring(0, 260, 15);
  private readonly tilt = new SecondOrderSpring(0, 180, 15);
  private readonly eyeOpen = new SecondOrderSpring(1, 360, 24);
  private readonly eyeWide = new SecondOrderSpring(1, 220, 16);
  private readonly happy = new SecondOrderSpring(0, 220, 16);
  private readonly squint = new SecondOrderSpring(0, 240, 18);
  private readonly winkR = new SecondOrderSpring(0, 320, 20);

  private pointerYaw = 0;
  private pointerPitch = 0;
  private pointerActive = false;
  private boopUntil = 0;
  private stateEnteredAt: number;
  private nextBlinkAt: number;
  private blinkEndAt = 0;
  private doubleBlink = false;

  constructor(options: LivingAvatarEngineOptions = {}) {
    this.sampleCount = options.sampleCount ?? DEFAULT_POLAR_SAMPLE_COUNT;
    this.shape = options.shape ?? "pebble";
    this.state = options.state ?? "idle";
    const seed = options.seed ?? "t3-bot";
    this.seedPhase = hashSeedToPhase(seed);
    this.nextRandom = createSeededRng(seed);
    this.showAura = options.showAura !== false;
    this.reducedMotion = options.reducedMotion === true;
    this.idleBehavior = options.idleBehavior ?? "breathe";

    const initialRadii = sampleShapeRadii(this.shape, this.sampleCount);
    this.radii = new Float32Array(initialRadii);
    this.radiiV = new Float32Array(this.sampleCount);

    const nowSec = options.nowSec ?? 0;
    this.stateEnteredAt = nowSec;
    this.nextBlinkAt = nowSec + 1.8 + (this.seedPhase % 2.4);

    if (this.reducedMotion || this.state !== "idle") {
      this.snapToStatePose(nowSec);
    }
  }

  getShape(): LivingAvatarShape {
    return this.shape;
  }

  getState(): LivingAvatarState {
    return this.state;
  }

  setShape(shape: LivingAvatarShape): void {
    if (this.shape === shape) return;
    this.shape = shape;
    if (this.reducedMotion) {
      const target = sampleShapeRadii(shape, this.sampleCount);
      this.radii.set(target);
      this.radiiV.fill(0);
    } else {
      this.scaleY.impulse(1.8);
    }
  }

  setState(nextState: LivingAvatarState, nowSec: number): void {
    if (this.state === nextState) return;
    this.state = nextState;
    this.stateEnteredAt = nowSec;
    if (this.reducedMotion) {
      this.snapToStatePose(nowSec);
      return;
    }
    if (nextState === "done") {
      this.offsetY.impulse(-110);
      this.scaleY.impulse(3.2);
    } else if (nextState === "alert") {
      this.offsetY.impulse(-65);
      this.scaleY.impulse(2.4);
    } else if (nextState === "notify") {
      this.offsetY.impulse(-52);
      this.scaleY.impulse(2.0);
    } else if (nextState === "error") {
      this.offsetX.impulse(95);
      this.tilt.impulse(45);
    } else if (nextState === "thinking") {
      this.scaleY.impulse(-1.2);
    } else if (nextState === "working") {
      this.offsetY.impulse(-40);
    }
  }

  setShowAura(showAura: boolean): void {
    this.showAura = showAura;
  }

  setIdleBehavior(behavior: LivingAvatarIdleBehavior): void {
    this.idleBehavior = behavior;
  }

  setReducedMotion(reduced: boolean, nowSec: number): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (reduced) {
      const target = sampleShapeRadii(this.shape, this.sampleCount);
      this.radii.set(target);
      this.radiiV.fill(0);
      this.snapToStatePose(nowSec);
    }
  }

  setPointer(nx: number, ny: number, active: boolean): void {
    this.pointerYaw = clamp(nx, -1, 1);
    this.pointerPitch = clamp(ny, -1, 1);
    this.pointerActive = active;
  }

  boop(nowSec: number): void {
    if (this.reducedMotion) return;
    this.boopUntil = nowSec + 0.65;
    this.scaleY.impulse(-4.5);
    this.offsetY.impulse(28);
    this.tilt.impulse((this.nextRandom() > 0.5 ? 1 : -1) * 85);
  }

  triggerColorPop(): void {
    if (this.reducedMotion) return;
    this.scaleY.impulse(-1.4);
  }

  private isMorphSettled(): boolean {
    const target = sampleShapeRadii(this.shape, this.sampleCount);
    for (let i = 0; i < this.sampleCount; i += 1) {
      if (Math.abs(this.radii[i]! - target[i]!) > 0.03 || Math.abs(this.radiiV[i]!) > 0.08) {
        return false;
      }
    }
    return true;
  }

  private arePoseSpringsSettled(): boolean {
    return (
      this.yaw.isSettled(0.004, 0.02) &&
      this.pitch.isSettled(0.004, 0.02) &&
      this.eyeYaw.isSettled(0.004, 0.02) &&
      this.eyePitch.isSettled(0.004, 0.02) &&
      this.scaleY.isSettled(0.003, 0.02) &&
      this.offsetY.isSettled(0.04, 0.2) &&
      this.offsetX.isSettled(0.04, 0.2) &&
      this.tilt.isSettled(0.05, 0.2) &&
      this.eyeOpen.isSettled(0.005, 0.02) &&
      this.eyeWide.isSettled(0.005, 0.02) &&
      this.happy.isSettled(0.005, 0.02) &&
      this.squint.isSettled(0.005, 0.02) &&
      this.winkR.isSettled(0.005, 0.02)
    );
  }

  isAwake(nowSec: number): boolean {
    if (this.reducedMotion) return false;
    if (this.state !== "idle") return true;
    if (this.idleBehavior === "breathe") return true;
    if (this.pointerActive || nowSec < this.boopUntil || nowSec < this.blinkEndAt) return true;
    return !this.isMorphSettled() || !this.arePoseSpringsSettled();
  }

  private computeTargetPose(t: number, elapsed: number, allowOscillation: boolean): TargetPose {
    let tYaw = 0;
    let tPitch = 0;
    let tEyeYaw = 0;
    let tEyePitch = 0;
    let tScaleY = 1;
    let tOffY = 0;
    let tOffX = 0;
    let tTilt = 0;
    let tOpen = 1;
    let tWide = 1;
    let tHappy = 0;
    let tSquint = 0;
    let tWinkR = 0;
    let wobbleAmp = 0;
    let wobbleSpeed = 2;

    switch (this.state) {
      case "idle": {
        if (allowOscillation && this.idleBehavior === "breathe") {
          tScaleY = 1 + 0.024 * Math.sin(t * 2.1 + this.seedPhase);
          tOffY = 1.2 * Math.sin(t * 2.1 + this.seedPhase - 0.6);
          tEyeYaw = 0.12 * Math.sin(t * 0.7 + this.seedPhase);
          tEyePitch = 0.06 * Math.cos(t * 0.5 + this.seedPhase);
        }
        break;
      }
      case "thinking": {
        if (allowOscillation) {
          tEyeYaw = 0.42 * Math.sin(t * 1.15 + this.seedPhase) + 0.22;
          tEyePitch = -0.36 + 0.1 * Math.cos(t * 1.4);
          tYaw = tEyeYaw * 0.6;
          tPitch = tEyePitch * 0.55;
          tTilt = 5.5 * Math.sin(t * 1.15 + this.seedPhase) + 3;
          tScaleY = 0.96 + 0.035 * Math.sin(t * 2.8);
          tOffY = -1.8 + 1.8 * Math.sin(t * 2.4);
          wobbleAmp = 0.75;
          wobbleSpeed = 2.6;
        } else {
          tEyeYaw = 0.28;
          tEyePitch = -0.32;
          tYaw = 0.18;
          tPitch = -0.18;
          tTilt = 4;
          tOffY = -1.5;
        }
        tSquint = 0.25;
        break;
      }
      case "working": {
        if (allowOscillation) {
          const scan = Math.sin(t * 4.4 + this.seedPhase);
          tEyeYaw = 0.58 * scan;
          tEyePitch = 0.14 + 0.08 * Math.sin(t * 8.8);
          tYaw = 0.32 * scan;
          tPitch = 0.12;
          tTilt = 4.2 * scan;
          const hop = Math.abs(Math.sin(t * 5.2 + this.seedPhase));
          tOffY = -3.8 * hop;
          tScaleY = 1 + 0.06 * (hop - 0.4);
          wobbleAmp = 0.55;
          wobbleSpeed = 4.5;
        } else {
          tEyeYaw = 0.34;
          tEyePitch = 0.14;
          tYaw = 0.2;
          tPitch = 0.1;
          tOffY = -2;
        }
        break;
      }
      case "alert": {
        tWide = 1.26;
        tEyePitch = -0.06;
        if (allowOscillation) {
          tOffY = -2.5 - 1.5 * Math.abs(Math.sin(t * 3.8));
          tScaleY = 1.04 + 0.03 * Math.sin(t * 3.8);
          tTilt = 2.5 * Math.sin(t * 7.6) * Math.exp(-Math.min(elapsed, 3) * 0.4);
        } else {
          tOffY = -2.5;
          tScaleY = 1.04;
        }
        break;
      }
      case "notify": {
        tWide = 1.14;
        tEyePitch = -0.08;
        if (allowOscillation) {
          tOffY = -2.0 + 1.4 * Math.sin(t * 3.1 + this.seedPhase);
          tScaleY = 1.02 + 0.028 * Math.sin(t * 3.1 + this.seedPhase);
          tTilt = 3.2 * Math.sin(t * 2.2 + this.seedPhase);
          tEyeYaw = 0.16 * Math.sin(t * 1.4 + this.seedPhase);
        } else {
          tOffY = -1.8;
          tScaleY = 1.02;
          tTilt = 2.5;
        }
        break;
      }
      case "done": {
        tHappy = 1;
        if (allowOscillation) {
          const beat = Math.abs(Math.sin(t * 4.2));
          tOffY = -4.2 * beat * Math.max(0.25, Math.exp(-elapsed * 0.55));
          tScaleY = 1 + 0.07 * Math.sin(t * 4.2) * Math.max(0.3, Math.exp(-elapsed * 0.55));
          tTilt = 4 * Math.sin(t * 2.6);
        } else {
          tOffY = -2;
          tScaleY = 1.03;
        }
        break;
      }
      case "error": {
        tSquint = 0.85;
        tOffY = 2.4;
        tScaleY = 0.93;
        tEyePitch = 0.18;
        if (allowOscillation) {
          const shake = Math.sin(elapsed * 22) * Math.exp(-elapsed * 2.4);
          tOffX = 4.5 * shake;
          tTilt = -5 + 7 * shake;
        } else {
          tTilt = -5;
        }
        break;
      }
      case "sleep": {
        tOpen = 0.06;
        tHappy = -0.6;
        tPitch = 0.25;
        if (allowOscillation) {
          tScaleY = 0.94 + 0.05 * Math.sin(t * 1.25 + this.seedPhase);
          tOffY = 3.5 + 1.2 * Math.sin(t * 1.25 + this.seedPhase);
          tTilt = -6 + 1.5 * Math.sin(t * 0.9);
        } else {
          tScaleY = 0.94;
          tOffY = 3.5;
          tTilt = -6;
        }
        break;
      }
    }

    if (this.pointerActive && this.state !== "sleep") {
      tEyeYaw = this.pointerYaw * 0.72;
      tEyePitch = this.pointerPitch * 0.62;
      tYaw = this.pointerYaw * 0.52;
      tPitch = this.pointerPitch * 0.45;
      tTilt += this.pointerYaw * 5.5;
    }

    const isBooped = allowOscillation && t < this.boopUntil;
    if (isBooped) {
      tHappy = 1;
      tWinkR = 0.85;
      tWide = 1.12;
    }

    const canBlink =
      allowOscillation &&
      this.state !== "sleep" &&
      this.state !== "done" &&
      !isBooped &&
      (this.state !== "idle" || this.idleBehavior === "breathe" || this.pointerActive);

    if (canBlink) {
      if (t >= this.nextBlinkAt) {
        this.blinkEndAt = t + 0.14;
        if (!this.doubleBlink && this.nextRandom() < 0.24) {
          this.doubleBlink = true;
          this.nextBlinkAt = t + 0.24;
        } else {
          this.doubleBlink = false;
          this.nextBlinkAt = t + 2.6 + this.nextRandom() * 3.4;
        }
      }
      if (t < this.blinkEndAt) {
        tOpen = 0.06;
      }
    }

    return {
      tYaw,
      tPitch,
      tEyeYaw,
      tEyePitch,
      tScaleY,
      tOffY,
      tOffX,
      tTilt,
      tOpen,
      tWide,
      tHappy,
      tSquint,
      tWinkR,
      wobbleAmp,
      wobbleSpeed,
    };
  }

  private snapToStatePose(nowSec: number): void {
    const pose = this.computeTargetPose(nowSec, 0, false);
    this.yaw.snap(pose.tYaw);
    this.pitch.snap(pose.tPitch);
    this.eyeYaw.snap(pose.tEyeYaw);
    this.eyePitch.snap(pose.tEyePitch);
    this.scaleY.snap(pose.tScaleY);
    this.offsetY.snap(pose.tOffY);
    this.offsetX.snap(pose.tOffX);
    this.tilt.snap(pose.tTilt);
    this.eyeOpen.snap(pose.tOpen);
    this.eyeWide.snap(pose.tWide);
    this.happy.snap(pose.tHappy);
    this.squint.snap(pose.tSquint);
    this.winkR.snap(pose.tWinkR);
  }

  tick(nowSec: number, dt: number): LivingAvatarFrame {
    const elapsed = Math.max(0, nowSec - this.stateEnteredAt);
    const allowOscillation = !this.reducedMotion;
    const pose = this.computeTargetPose(nowSec, elapsed, allowOscillation);

    if (this.reducedMotion) {
      const targetRadii = sampleShapeRadii(this.shape, this.sampleCount);
      this.radii.set(targetRadii);
      this.radiiV.fill(0);
      this.yaw.snap(pose.tYaw);
      this.pitch.snap(pose.tPitch);
      this.eyeYaw.snap(pose.tEyeYaw);
      this.eyePitch.snap(pose.tEyePitch);
      this.scaleY.snap(pose.tScaleY);
      this.offsetY.snap(pose.tOffY);
      this.offsetX.snap(pose.tOffX);
      this.tilt.snap(pose.tTilt);
      this.eyeOpen.snap(pose.tOpen);
      this.eyeWide.snap(pose.tWide);
      this.happy.snap(pose.tHappy);
      this.squint.snap(pose.tSquint);
      this.winkR.snap(pose.tWinkR);
    } else {
      const clampedDt = clamp(dt, 0.001, 0.04);
      const targetRadii = sampleShapeRadii(this.shape, this.sampleCount);
      for (let i = 0; i < this.sampleCount; i += 1) {
        const current = this.radii[i]!;
        const velocity = this.radiiV[i]!;
        const force = -MORPH_STIFFNESS * (current - targetRadii[i]!) - MORPH_DAMPING * velocity;
        const nextV = velocity + force * clampedDt;
        this.radiiV[i] = nextV;
        this.radii[i] = current + nextV * clampedDt;
      }

      this.yaw.target = pose.tYaw;
      this.yaw.step(clampedDt);
      this.pitch.target = pose.tPitch;
      this.pitch.step(clampedDt);
      this.eyeYaw.target = pose.tEyeYaw;
      this.eyeYaw.step(clampedDt);
      this.eyePitch.target = pose.tEyePitch;
      this.eyePitch.step(clampedDt);
      this.scaleY.target = pose.tScaleY;
      this.scaleY.step(clampedDt);
      this.offsetY.target = pose.tOffY;
      this.offsetY.step(clampedDt);
      this.offsetX.target = pose.tOffX;
      this.offsetX.step(clampedDt);
      this.tilt.target = pose.tTilt;
      this.tilt.step(clampedDt);
      this.eyeOpen.target = pose.tOpen;
      this.eyeOpen.step(clampedDt);
      this.eyeWide.target = pose.tWide;
      this.eyeWide.step(clampedDt);
      this.happy.target = pose.tHappy;
      this.happy.step(clampedDt);
      this.squint.target = pose.tSquint;
      this.squint.step(clampedDt);
      this.winkR.target = pose.tWinkR;
      this.winkR.step(clampedDt);
    }

    const scaleY = clamp(this.scaleY.x, 0.72, 1.32);
    const scaleX = 1 / Math.sqrt(scaleY);

    const bodyPath = radiiToClosedBezierPath(
      this.radii,
      50,
      50,
      pose.wobbleAmp,
      nowSec * pose.wobbleSpeed,
      scaleX,
      scaleY,
    );
    const bodyTransform = `translate(${this.offsetX.x.toFixed(2)}, ${this.offsetY.x.toFixed(2)}) rotate(${this.tilt.x.toFixed(2)} 50 50)`;

    const gradFx = 34 - this.yaw.x * 11;
    const gradFy = 24 - this.pitch.x * 10;
    const gradCx = gradFx + 3;
    const gradCy = gradFy + 4;
    const glossCx = 38 - this.yaw.x * 5;
    const glossCy = 31 - this.pitch.x * 4;

    const lift = Math.max(0, -this.offsetY.x);
    const shadowRx = Math.max(10, 26 * scaleX - lift * 0.7);
    const shadowOpacity = Math.max(0.28, 0.9 - lift * 0.05);

    const yawRad = this.eyeYaw.x * 0.44;
    const pitchRad = this.eyePitch.x * 0.38;
    const eyeL = computeEyeFrame(
      -0.37,
      yawRad,
      pitchRad,
      this.eyeWide.x,
      this.eyeOpen.x,
      this.happy.x,
      this.squint.x,
      0,
    );
    const eyeR = computeEyeFrame(
      0.37,
      yawRad,
      pitchRad,
      this.eyeWide.x,
      this.eyeOpen.x,
      this.happy.x,
      this.squint.x,
      this.winkR.x,
    );

    const fx = computeFxFrame(this.state, this.showAura, this.reducedMotion, nowSec, elapsed);
    const settled = !this.isAwake(nowSec);

    return {
      bodyPath,
      bodyTransform,
      offsetX: this.offsetX.x,
      offsetY: this.offsetY.x,
      tiltDeg: this.tilt.x,
      scaleX,
      scaleY,
      gradFx,
      gradFy,
      gradCx,
      gradCy,
      glossCx,
      glossCy,
      shadowRx,
      shadowOpacity,
      eyeL,
      eyeR,
      fx,
      settled,
    };
  }
}

export function sampleStaticLivingFrame(options: {
  readonly shape: LivingAvatarShape;
  readonly state: LivingAvatarState;
  readonly sampleCount?: number;
  readonly showAura?: boolean;
}): LivingAvatarFrame {
  const engine = new LivingAvatarEngine({
    shape: options.shape,
    state: options.state,
    ...(options.sampleCount !== undefined ? { sampleCount: options.sampleCount } : {}),
    ...(options.showAura !== undefined ? { showAura: options.showAura } : {}),
    reducedMotion: true,
    idleBehavior: "settle",
    nowSec: 0,
  });
  return engine.tick(0, 0);
}
