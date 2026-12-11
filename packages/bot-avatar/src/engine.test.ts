import { describe, expect, it } from "vite-plus/test";

import {
  getLivingAvatarPalette,
  getStaticShapePath,
  hashSeedToPhase,
  LIVING_AVATAR_PALETTES,
  LIVING_AVATAR_SHAPES,
  LivingAvatarEngine,
  resolveBudgetTier,
  sampleCountForTier,
  sampleShapeRadii,
  sampleStaticLivingFrame,
  SecondOrderSpring,
  type LivingAvatarState,
} from "./index.ts";

const ALL_STATES: ReadonlyArray<LivingAvatarState> = [
  "idle",
  "thinking",
  "working",
  "alert",
  "notify",
  "done",
  "error",
  "sleep",
];

describe("@t3tools/bot-avatar", () => {
  it("generates closed cubic Bezier paths for all 8 shapes filling 88–95% of the viewBox without clipping", () => {
    for (const shape of LIVING_AVATAR_SHAPES) {
      const radii = sampleShapeRadii(shape, 48);
      expect(radii.length).toBe(48);
      let minX = 100;
      let maxX = 0;
      let minY = 100;
      let maxY = 0;
      for (let i = 0; i < radii.length; i += 1) {
        const r = radii[i]!;
        expect(Number.isFinite(r)).toBe(true);
        expect(r).toBeGreaterThan(30);
        expect(r).toBeLessThan(60);
        const theta = (i / radii.length) * Math.PI * 2;
        const x = 50 + Math.cos(theta) * r;
        const y = 50 + Math.sin(theta) * r;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
      const span = Math.max(maxX - minX, maxY - minY);
      expect(span).toBeGreaterThanOrEqual(88);
      expect(span).toBeLessThanOrEqual(95.5);
      expect(minX).toBeGreaterThan(1);
      expect(maxX).toBeLessThan(99);
      expect(minY).toBeGreaterThan(1);
      expect(maxY).toBeLessThan(99);

      const path = getStaticShapePath(shape, 48);
      expect(path.startsWith("M ")).toBe(true);
      expect(path.endsWith(" Z")).toBe(true);
      expect(path.includes("NaN")).toBe(false);
      expect(path.split(" C ").length - 1).toBe(48);
    }
  });

  it("provides at least 8 palettes with complete satin color tokens and safe fallback", () => {
    expect(LIVING_AVATAR_PALETTES.length).toBeGreaterThanOrEqual(8);
    for (const palette of LIVING_AVATAR_PALETTES) {
      expect(palette.light).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(palette.base).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(palette.deep).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(palette.eye).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(palette.rim).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(getLivingAvatarPalette(palette.id)).toEqual(palette);
    }
    expect(getLivingAvatarPalette("non-existent").id).toBe("cobalt");
  });

  it("exhibits underdamped overshoot and converges cleanly on SecondOrderSpring", () => {
    const spring = new SecondOrderSpring(0, 240, 15);
    spring.target = 1;
    let maxVal = 0;
    for (let i = 0; i < 180; i += 1) {
      spring.step(1 / 60);
      if (spring.x > maxVal) maxVal = spring.x;
    }
    expect(maxVal).toBeGreaterThan(1.05);
    expect(spring.isSettled()).toBe(true);
    expect(Math.abs(spring.x - 1)).toBeLessThan(0.002);
  });

  it("morphs smoothly between shapes and preserves squash-and-stretch volume", () => {
    const engine = new LivingAvatarEngine({
      shape: "pebble",
      state: "idle",
      seed: "morph-test",
      idleBehavior: "settle",
      nowSec: 0,
    });
    const initialPath = engine.tick(0, 1 / 60).bodyPath;

    engine.setShape("star");
    const midFrame = engine.tick(0.05, 1 / 60);
    expect(midFrame.bodyPath).not.toBe(initialPath);
    expect(Math.abs(midFrame.scaleX * midFrame.scaleX * midFrame.scaleY - 1)).toBeLessThan(0.001);

    let frame = midFrame;
    for (let i = 1; i <= 180; i += 1) {
      frame = engine.tick(0.05 + i / 60, 1 / 60);
    }
    expect(frame.settled).toBe(true);
    expect(engine.isAwake(4)).toBe(false);
  });

  it("produces distinct expressions and ambient FX across all 8 states", () => {
    for (const state of ALL_STATES) {
      const engine = new LivingAvatarEngine({
        shape: "pebble",
        state,
        seed: `state-${state}`,
        nowSec: 0,
      });
      let frame = engine.tick(0, 1 / 60);
      for (let i = 1; i <= 30; i += 1) {
        frame = engine.tick(i / 60, 1 / 60);
      }
      expect(frame.bodyPath.includes("NaN")).toBe(false);
      if (state === "done" || state === "sleep") {
        expect(frame.eyeL.mode).toBe("arc");
        expect(frame.eyeR.mode).toBe("arc");
      }
      if (state === "alert") {
        expect(frame.fx.alertRingOpacity).toBeGreaterThan(0);
      }
      if (state === "notify") {
        expect(frame.fx.notifyRingOpacity).toBeGreaterThan(0);
      }
      if (state === "thinking" || state === "working") {
        expect(frame.fx.innerGlowOpacity).toBeGreaterThan(0);
        expect(frame.fx.orbitOpacity).toBe(0);
      }
      if (state === "done") {
        expect(frame.fx.doneSparksOpacity).toBeGreaterThan(0);
      }
      if (state === "sleep") {
        expect(frame.fx.zzzOpacity).toBeGreaterThan(0);
      }
    }
  });

  it("lets eyes lead body turn under pointer gaze and reacts playfully to boop", () => {
    const engine = new LivingAvatarEngine({
      shape: "squircle",
      state: "idle",
      seed: "gaze-boop",
      idleBehavior: "settle",
      nowSec: 0,
    });
    engine.setPointer(1, 0, true);
    const early = engine.tick(0.05, 1 / 60);
    // Eyes project rightward faster than the radial light gradient shifts for the body.
    expect(early.eyeL.cx + early.eyeR.cx).toBeGreaterThan(100);

    engine.setPointer(0, 0, false);
    engine.boop(1.0);
    let boopFrame = engine.tick(1.05, 1 / 60);
    for (let i = 1; i <= 12; i += 1) {
      boopFrame = engine.tick(1.05 + i / 60, 1 / 60);
    }
    expect(boopFrame.eyeR.mode).toBe("arc");
    expect(boopFrame.scaleY).not.toBe(1);
  });

  it("staggers blink phase deterministically by seed and settles immediately under reducedMotion", () => {
    expect(hashSeedToPhase("bot-alpha")).not.toBe(hashSeedToPhase("bot-beta"));

    const reducedFrame = sampleStaticLivingFrame({
      shape: "cloud",
      state: "thinking",
      sampleCount: sampleCountForTier(resolveBudgetTier(28)),
    });
    expect(reducedFrame.settled).toBe(true);
    expect(reducedFrame.fx.innerGlowOpacity).toBeGreaterThan(0);
    expect(reducedFrame.fx.orbitOpacity).toBe(0);
    expect(resolveBudgetTier(48)).toBe("hero");
    expect(resolveBudgetTier(30)).toBe("standard");
    expect(resolveBudgetTier(16)).toBe("micro");
  });
});
