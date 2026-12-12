import {
  getLivingAvatarPalette,
  LIVING_AVATAR_SVG_COLORS,
  LivingAvatarEngine,
  resolveBudgetTier,
  sampleCountForTier,
  sampleStaticLivingFrame,
  type LivingAvatarEyeFrame,
  type LivingAvatarFrame,
  type LivingAvatarIdleBehavior,
} from "@t3tools/bot-avatar";
import {
  resolveLivingAvatarInput,
  resolveWinkfoldAvatarInput,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import type { BotAvatar as BotAvatarConfig, BotProfile } from "@t3tools/contracts";
import Avatar, { type AvatarMotion, type ProfileReaction } from "@winkfold/avatars";
import { type RefObject, useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { livingAvatarTicker, type LivingAvatarTickerClient } from "./livingAvatarTicker";

interface BotAvatarProps {
  readonly avatar: BotAvatarConfig;
  readonly state?: BotAvatarVisualState;
  readonly celebrateOnIdle?: boolean;
  readonly size?: number;
  readonly className?: string;
  readonly interactive?: boolean;
  readonly motion?: AvatarMotion;
  readonly pointerContainerRef?: RefObject<HTMLElement | null>;
  readonly showAura?: boolean;
}

const DONE_CELEBRATION_MS = 1_800;

function getNowSec(): number {
  return typeof performance !== "undefined" ? performance.now() / 1000 : 0;
}

function avatarSignature(avatar: BotAvatarConfig): string {
  switch (avatar.kind) {
    case "living":
      return `living:${avatar.shape}:${avatar.palette}:${avatar.seed ?? ""}`;
    case "winkfold":
      return `winkfold:${avatar.variant}:${avatar.shape}:${avatar.seed}:${avatar.avatarId ?? ""}`;
    case "bloub":
      return `bloub:${avatar.shape}:${avatar.color}:${avatar.expression}`;
    case "asset":
      return `asset:${avatar.assetPath}`;
  }
}

function isBusyState(state: BotAvatarVisualState): boolean {
  return state === "thinking" || state === "working";
}

function useEffectiveAvatarState(
  state: BotAvatarVisualState,
  celebrateOnIdle: boolean,
): BotAvatarVisualState {
  const [prevState, setPrevState] = useState<BotAvatarVisualState>(state);
  const [celebratingDone, setCelebratingDone] = useState(false);

  if (prevState !== state) {
    setPrevState(state);
    if (celebrateOnIdle && isBusyState(prevState) && state === "idle") {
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

  return state === "idle" && celebratingDone ? "done" : state;
}

interface LivingSvgDomRefs {
  bodyGroup: SVGGElement | null;
  bodyPath: SVGPathElement | null;
  clipPath: SVGPathElement | null;
  innerEdgePath: SVGPathElement | null;
  grad: SVGRadialGradientElement | null;
  gloss: SVGEllipseElement | null;
  innerGlow: SVGCircleElement | null;
  shadow: SVGEllipseElement | null;
  eyeLPill: SVGRectElement | null;
  eyeLArc: SVGPathElement | null;
  eyeLShine: SVGCircleElement | null;
  eyeRPill: SVGRectElement | null;
  eyeRArc: SVGPathElement | null;
  eyeRShine: SVGCircleElement | null;
  alertRing: SVGCircleElement | null;
  notifyRing: SVGCircleElement | null;
  doneGroup: SVGGElement | null;
  spark1: SVGPathElement | null;
  spark2: SVGPathElement | null;
  spark3: SVGCircleElement | null;
  zzz: SVGTextElement | null;
}

function paintEye(
  pill: SVGRectElement | null,
  arc: SVGPathElement | null,
  shine: SVGCircleElement | null,
  eye: LivingAvatarEyeFrame,
) {
  if (eye.mode === "arc") {
    pill?.setAttribute("opacity", "0");
    if (arc) {
      arc.setAttribute("opacity", "1");
      arc.setAttribute("d", eye.arcPath);
    }
    shine?.setAttribute("opacity", "0");
    return;
  }
  arc?.setAttribute("opacity", "0");
  if (pill) {
    pill.setAttribute("opacity", "1");
    pill.setAttribute("x", eye.x.toFixed(2));
    pill.setAttribute("y", eye.y.toFixed(2));
    pill.setAttribute("width", eye.width.toFixed(2));
    pill.setAttribute("height", eye.height.toFixed(2));
    pill.setAttribute("rx", eye.rx.toFixed(2));
  }
  if (shine) {
    shine.setAttribute("cx", eye.shineX.toFixed(2));
    shine.setAttribute("cy", eye.shineY.toFixed(2));
    shine.setAttribute("opacity", eye.shineOpacity.toFixed(2));
  }
}

function applyFrameToDom(dom: LivingSvgDomRefs, frame: LivingAvatarFrame) {
  if (dom.bodyPath) dom.bodyPath.setAttribute("d", frame.bodyPath);
  if (dom.clipPath) dom.clipPath.setAttribute("d", frame.bodyPath);
  if (dom.innerEdgePath) dom.innerEdgePath.setAttribute("d", frame.bodyPath);
  if (dom.bodyGroup) dom.bodyGroup.setAttribute("transform", frame.bodyTransform);

  if (dom.grad) {
    dom.grad.setAttribute("fx", `${frame.gradFx.toFixed(1)}%`);
    dom.grad.setAttribute("fy", `${frame.gradFy.toFixed(1)}%`);
    dom.grad.setAttribute("cx", `${frame.gradCx.toFixed(1)}%`);
    dom.grad.setAttribute("cy", `${frame.gradCy.toFixed(1)}%`);
  }
  if (dom.gloss) {
    dom.gloss.setAttribute("cx", frame.glossCx.toFixed(1));
    dom.gloss.setAttribute("cy", frame.glossCy.toFixed(1));
  }
  if (dom.shadow) {
    dom.shadow.setAttribute("rx", frame.shadowRx.toFixed(1));
    dom.shadow.setAttribute("opacity", frame.shadowOpacity.toFixed(2));
  }

  paintEye(dom.eyeLPill, dom.eyeLArc, dom.eyeLShine, frame.eyeL);
  paintEye(dom.eyeRPill, dom.eyeRArc, dom.eyeRShine, frame.eyeR);

  const { fx } = frame;
  if (dom.innerGlow) {
    dom.innerGlow.setAttribute("opacity", fx.innerGlowOpacity.toFixed(2));
  }
  if (dom.alertRing) {
    dom.alertRing.setAttribute("r", fx.alertRingRadius.toFixed(1));
    dom.alertRing.setAttribute("opacity", fx.alertRingOpacity.toFixed(2));
  }
  if (dom.notifyRing) {
    dom.notifyRing.setAttribute("r", fx.notifyRingRadius.toFixed(1));
    dom.notifyRing.setAttribute("opacity", fx.notifyRingOpacity.toFixed(2));
  }
  if (dom.doneGroup) {
    dom.doneGroup.setAttribute("opacity", fx.doneSparksOpacity.toFixed(2));
    if (fx.doneSparksOpacity > 0.01) {
      dom.spark1?.setAttribute("transform", fx.spark1Transform);
      dom.spark2?.setAttribute("transform", fx.spark2Transform);
      dom.spark3?.setAttribute("cx", fx.spark3Cx.toFixed(1));
      dom.spark3?.setAttribute("cy", fx.spark3Cy.toFixed(1));
    }
  }
  if (dom.zzz) {
    dom.zzz.setAttribute("opacity", fx.zzzOpacity.toFixed(2));
    if (fx.zzzOpacity > 0.01) {
      dom.zzz.setAttribute("x", fx.zzzX.toFixed(1));
      dom.zzz.setAttribute("y", fx.zzzY.toFixed(1));
    }
  }
}

function collectSvgDomRefs(svg: SVGSVGElement): LivingSvgDomRefs {
  return {
    bodyGroup: svg.querySelector<SVGGElement>('[data-la="body-group"]'),
    bodyPath: svg.querySelector<SVGPathElement>('[data-la="body-path"]'),
    clipPath: svg.querySelector<SVGPathElement>('[data-la="clip-path"]'),
    innerEdgePath: svg.querySelector<SVGPathElement>('[data-la="inner-edge"]'),
    grad: svg.querySelector<SVGRadialGradientElement>('[data-la="grad"]'),
    gloss: svg.querySelector<SVGEllipseElement>('[data-la="gloss"]'),
    innerGlow: svg.querySelector<SVGCircleElement>('[data-la="inner-glow"]'),
    shadow: svg.querySelector<SVGEllipseElement>('[data-la="shadow"]'),
    eyeLPill: svg.querySelector<SVGRectElement>('[data-la="eye-l-pill"]'),
    eyeLArc: svg.querySelector<SVGPathElement>('[data-la="eye-l-arc"]'),
    eyeLShine: svg.querySelector<SVGCircleElement>('[data-la="eye-l-shine"]'),
    eyeRPill: svg.querySelector<SVGRectElement>('[data-la="eye-r-pill"]'),
    eyeRArc: svg.querySelector<SVGPathElement>('[data-la="eye-r-arc"]'),
    eyeRShine: svg.querySelector<SVGCircleElement>('[data-la="eye-r-shine"]'),
    alertRing: svg.querySelector<SVGCircleElement>('[data-la="alert-ring"]'),
    notifyRing: svg.querySelector<SVGCircleElement>('[data-la="notify-ring"]'),
    doneGroup: svg.querySelector<SVGGElement>('[data-la="done-group"]'),
    spark1: svg.querySelector<SVGPathElement>('[data-la="spark-1"]'),
    spark2: svg.querySelector<SVGPathElement>('[data-la="spark-2"]'),
    spark3: svg.querySelector<SVGCircleElement>('[data-la="spark-3"]'),
    zzz: svg.querySelector<SVGTextElement>('[data-la="zzz"]'),
  };
}

function LivingBotAvatar({
  avatar,
  effectiveState,
  size,
  className,
  interactive,
  motion,
  pointerContainerRef,
  showAura,
}: {
  readonly avatar: BotAvatarConfig;
  readonly effectiveState: BotAvatarVisualState;
  readonly size: number;
  readonly className?: string | undefined;
  readonly interactive?: boolean | undefined;
  readonly motion?: AvatarMotion | undefined;
  readonly pointerContainerRef?: RefObject<HTMLElement | null> | undefined;
  readonly showAura?: boolean | undefined;
}) {
  const reactId = useId();
  const uid = reactId.replace(/:/g, "");
  const resolved = resolveLivingAvatarInput(avatar);
  const palette = getLivingAvatarPalette(resolved.palette);
  const budgetTier = resolveBudgetTier(size);
  const sampleCount = sampleCountForTier(budgetTier);
  const isMicro = budgetTier === "micro";
  const isHero = budgetTier === "hero";
  const isLightPalette = palette.id === "cream";
  const resolvedInteractive = interactive ?? (motion !== "off" && size >= 24);
  const resolvedShowAura = showAura ?? !isMicro;
  const idleBehavior: LivingAvatarIdleBehavior =
    motion === "off"
      ? "settle"
      : motion === "always"
        ? "breathe"
        : budgetTier === "hero"
          ? "breathe"
          : "settle";
  const staticOnly = motion === "off";

  const initialFrame = sampleStaticLivingFrame({
    shape: resolved.shape,
    state: effectiveState,
    sampleCount,
    showAura: resolvedShowAura,
  });

  const containerRef = useRef<HTMLSpanElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const engineRef = useRef<LivingAvatarEngine | null>(null);
  const clientRef = useRef<LivingAvatarTickerClient | null>(null);
  const lastPaletteRef = useRef(resolved.palette);
  const latestConfigRef = useRef({
    shape: resolved.shape,
    palette: resolved.palette,
    seed: resolved.seed,
    state: effectiveState,
    showAura: resolvedShowAura,
    idleBehavior,
  });
  const domRef = useRef<LivingSvgDomRefs | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this mounted SVG DOM instance with the shared global rAF ticker
  useEffect(() => {
    const element = containerRef.current;
    const svg = svgRef.current;
    if (!element || !svg) return;

    const dom = collectSvgDomRefs(svg);
    domRef.current = dom;
    const initialConfig = latestConfigRef.current;
    const nowSec = getNowSec();
    const engine = new LivingAvatarEngine({
      shape: initialConfig.shape,
      state: initialConfig.state,
      seed: initialConfig.seed,
      sampleCount,
      showAura: initialConfig.showAura,
      reducedMotion: staticOnly || livingAvatarTicker.isReducedMotion(),
      idleBehavior: initialConfig.idleBehavior,
      nowSec,
    });
    engineRef.current = engine;
    lastPaletteRef.current = initialConfig.palette;
    applyFrameToDom(dom, engine.tick(nowSec, 0));

    if (staticOnly) {
      clientRef.current = null;
      return () => {
        engineRef.current = null;
        domRef.current = null;
      };
    }

    const client: LivingAvatarTickerClient = {
      element,
      tick(dtSec, tickNowSec) {
        const frame = engine.tick(tickNowSec, dtSec);
        if (domRef.current) {
          applyFrameToDom(domRef.current, frame);
        }
        return engine.isAwake(tickNowSec);
      },
      onReducedMotionChange(reduced) {
        engine.setReducedMotion(reduced, getNowSec());
      },
    };
    clientRef.current = client;
    const unregister = livingAvatarTicker.register(client);

    return () => {
      unregister();
      clientRef.current = null;
      engineRef.current = null;
      domRef.current = null;
    };
  }, [sampleCount, staticOnly]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs shape, state, palette pop, and idle budget onto the imperative spring engine without recreating springs
  useEffect(() => {
    latestConfigRef.current = {
      shape: resolved.shape,
      palette: resolved.palette,
      seed: resolved.seed,
      state: effectiveState,
      showAura: resolvedShowAura,
      idleBehavior,
    };
    const engine = engineRef.current;
    const dom = domRef.current;
    if (!engine || !dom) return;
    const nowSec = getNowSec();
    engine.setShape(resolved.shape);
    engine.setState(effectiveState, nowSec);
    if (lastPaletteRef.current !== resolved.palette) {
      lastPaletteRef.current = resolved.palette;
      engine.triggerColorPop();
    }
    engine.setShowAura(resolvedShowAura);
    engine.setIdleBehavior(idleBehavior);
    engine.setReducedMotion(staticOnly || livingAvatarTicker.isReducedMotion(), nowSec);
    // Re-collect optional palette-dependent refs (e.g. light-palette inner edge) when palette switches.
    const nextDom = svgRef.current ? collectSvgDomRefs(svgRef.current) : dom;
    domRef.current = nextDom;
    applyFrameToDom(nextDom, engine.tick(nowSec, 0));
    if (!staticOnly && clientRef.current) {
      livingAvatarTicker.wake(clientRef.current);
    }
  }, [
    effectiveState,
    idleBehavior,
    resolved.palette,
    resolved.seed,
    resolved.shape,
    resolvedShowAura,
    staticOnly,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches passive DOM pointermove/pointerleave gaze listeners while interactive
  useEffect(() => {
    if (!resolvedInteractive || staticOnly) return;
    const target = pointerContainerRef?.current ?? containerRef.current;
    if (!target) return;

    const handlePointerMove = (event: PointerEvent) => {
      const engine = engineRef.current;
      const avatarEl = containerRef.current;
      if (!engine || !avatarEl) return;
      const rect = avatarEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const range = Math.max(rect.width * 1.8, 96);
      const nx = Math.max(-1, Math.min(1, (event.clientX - cx) / range));
      const ny = Math.max(-1, Math.min(1, (event.clientY - cy) / range));
      engine.setPointer(nx, ny, true);
      if (clientRef.current) {
        livingAvatarTicker.wake(clientRef.current);
      }
    };

    const handlePointerLeave = () => {
      const engine = engineRef.current;
      if (!engine) return;
      engine.setPointer(0, 0, false);
      if (clientRef.current) {
        livingAvatarTicker.wake(clientRef.current);
      }
    };

    target.addEventListener("pointermove", handlePointerMove, { passive: true });
    target.addEventListener("pointerleave", handlePointerLeave, { passive: true });
    return () => {
      target.removeEventListener("pointermove", handlePointerMove);
      target.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, [pointerContainerRef, resolvedInteractive, staticOnly]);

  const handlePointerDown = () => {
    if (!resolvedInteractive || staticOnly) return;
    const engine = engineRef.current;
    if (!engine) return;
    engine.boop(getNowSec());
    if (clientRef.current) {
      livingAvatarTicker.wake(clientRef.current);
    }
  };

  const gradId = `t3la-g-${uid}`;
  const glossId = `t3la-gl-${uid}`;
  const glowId = `t3la-gw-${uid}`;
  const clipId = `t3la-cp-${uid}`;
  const eyeArcStrokeWidth = isMicro ? 5 : 4.2;
  const shineRadius = isMicro ? 0 : 2.5;
  const ringStroke =
    effectiveState === "error"
      ? LIVING_AVATAR_SVG_COLORS.errorStroke
      : LIVING_AVATAR_SVG_COLORS.alertStroke;

  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center",
        resolvedInteractive && !staticOnly && "cursor-pointer",
        className,
      )}
      onPointerDown={handlePointerDown}
      ref={containerRef}
      style={{ width: size, height: size }}
    >
      <svg
        className="block size-full overflow-visible"
        fill="none"
        height={size}
        ref={svgRef}
        style={{ width: size, height: size, margin: 0 }}
        viewBox="0 0 100 100"
        width={size}
      >
        <defs>
          <radialGradient cx="50%" cy="50%" data-la="grad" fx="34%" fy="24%" id={gradId} r="68%">
            <stop offset="0%" stopColor={palette.light} />
            <stop offset="54%" stopColor={palette.base} />
            <stop offset="100%" stopColor={palette.deep} />
          </radialGradient>
          <clipPath id={clipId}>
            <path d={initialFrame.bodyPath} data-la="clip-path" />
          </clipPath>
          <radialGradient cx="50%" cy="48%" id={glowId} r="50%">
            <stop offset="0%" stopColor={palette.light} stopOpacity="0.85" />
            <stop offset="65%" stopColor={palette.light} stopOpacity="0.22" />
            <stop offset="100%" stopColor={palette.light} stopOpacity="0" />
          </radialGradient>
          {!isMicro ? (
            <linearGradient id={glossId} x1="0%" x2="0%" y1="0%" y2="100%">
              <stop
                offset="0%"
                stopColor={LIVING_AVATAR_SVG_COLORS.gloss}
                stopOpacity={isLightPalette ? "0.24" : "0.34"}
              />
              <stop offset="100%" stopColor={LIVING_AVATAR_SVG_COLORS.gloss} stopOpacity="0" />
            </linearGradient>
          ) : null}
        </defs>

        {isHero ? (
          <ellipse
            cx="50"
            cy="96.5"
            data-la="shadow"
            fill={LIVING_AVATAR_SVG_COLORS.shadow}
            opacity={initialFrame.shadowOpacity}
            rx={initialFrame.shadowRx}
            ry="3"
          />
        ) : null}

        <circle
          cx="50"
          cy="50"
          data-la="alert-ring"
          fill="none"
          opacity={initialFrame.fx.alertRingOpacity}
          r={initialFrame.fx.alertRingRadius}
          stroke={ringStroke}
          strokeWidth="2.4"
        />
        <circle
          cx="50"
          cy="50"
          data-la="notify-ring"
          fill="none"
          opacity={initialFrame.fx.notifyRingOpacity}
          r={initialFrame.fx.notifyRingRadius}
          stroke={palette.light}
          strokeWidth="2.2"
        />

        <g data-la="body-group" transform={initialFrame.bodyTransform}>
          <path d={initialFrame.bodyPath} data-la="body-path" fill={`url(#${gradId})`} />
          <g clipPath={`url(#${clipId})`}>
            <circle
              cx="50"
              cy="48"
              data-la="inner-glow"
              fill={`url(#${glowId})`}
              opacity={initialFrame.fx.innerGlowOpacity}
              r="36"
            />
            {!isMicro ? (
              <ellipse
                cx={initialFrame.glossCx}
                cy={initialFrame.glossCy}
                data-la="gloss"
                fill={`url(#${glossId})`}
                rx="22"
                ry="11.5"
                transform="rotate(-18 38 27)"
              />
            ) : null}
            {isLightPalette ? (
              <path
                d={initialFrame.bodyPath}
                data-la="inner-edge"
                fill="none"
                stroke={LIVING_AVATAR_SVG_COLORS.lightPaletteInnerEdge}
                strokeWidth="2.2"
              />
            ) : null}
          </g>

          <rect
            data-la="eye-l-pill"
            fill={palette.eye}
            height={initialFrame.eyeL.height}
            opacity={initialFrame.eyeL.mode === "pill" ? 1 : 0}
            rx={initialFrame.eyeL.rx}
            width={initialFrame.eyeL.width}
            x={initialFrame.eyeL.x}
            y={initialFrame.eyeL.y}
          />
          <path
            d={initialFrame.eyeL.arcPath}
            data-la="eye-l-arc"
            fill="none"
            opacity={initialFrame.eyeL.mode === "arc" ? 1 : 0}
            stroke={palette.eye}
            strokeLinecap="round"
            strokeWidth={eyeArcStrokeWidth}
          />
          {shineRadius > 0 ? (
            <circle
              cx={initialFrame.eyeL.shineX}
              cy={initialFrame.eyeL.shineY}
              data-la="eye-l-shine"
              fill={LIVING_AVATAR_SVG_COLORS.shine}
              opacity={initialFrame.eyeL.shineOpacity}
              r={shineRadius}
            />
          ) : null}

          <rect
            data-la="eye-r-pill"
            fill={palette.eye}
            height={initialFrame.eyeR.height}
            opacity={initialFrame.eyeR.mode === "pill" ? 1 : 0}
            rx={initialFrame.eyeR.rx}
            width={initialFrame.eyeR.width}
            x={initialFrame.eyeR.x}
            y={initialFrame.eyeR.y}
          />
          <path
            d={initialFrame.eyeR.arcPath}
            data-la="eye-r-arc"
            fill="none"
            opacity={initialFrame.eyeR.mode === "arc" ? 1 : 0}
            stroke={palette.eye}
            strokeLinecap="round"
            strokeWidth={eyeArcStrokeWidth}
          />
          {shineRadius > 0 ? (
            <circle
              cx={initialFrame.eyeR.shineX}
              cy={initialFrame.eyeR.shineY}
              data-la="eye-r-shine"
              fill={LIVING_AVATAR_SVG_COLORS.shine}
              opacity={initialFrame.eyeR.shineOpacity}
              r={shineRadius}
            />
          ) : null}
        </g>

        <g data-la="done-group" opacity={initialFrame.fx.doneSparksOpacity}>
          <path
            d="M0,-6 L1.5,-1.5 L6,0 L1.5,1.5 L0,6 L-1.5,1.5 L-6,0 L-1.5,-1.5 Z"
            data-la="spark-1"
            fill={LIVING_AVATAR_SVG_COLORS.sparkGold}
            transform={initialFrame.fx.spark1Transform}
          />
          <path
            d="M0,-5 L1.2,-1.2 L5,0 L1.2,1.2 L0,5 L-1.2,1.2 L-5,0 L-1.2,-1.2 Z"
            data-la="spark-2"
            fill={palette.light}
            transform={initialFrame.fx.spark2Transform}
          />
          <circle
            cx={initialFrame.fx.spark3Cx}
            cy={initialFrame.fx.spark3Cy}
            data-la="spark-3"
            fill={LIVING_AVATAR_SVG_COLORS.sparkWhite}
            r="2"
          />
        </g>

        <text
          data-la="zzz"
          fill={palette.light}
          fontFamily="system-ui, sans-serif"
          fontSize="11"
          fontWeight="700"
          opacity={initialFrame.fx.zzzOpacity}
          x={initialFrame.fx.zzzX}
          y={initialFrame.fx.zzzY}
        >
          z
        </text>
      </svg>
    </span>
  );
}

function WinkfoldBotAvatar({
  avatar,
  effectiveState,
  size,
  className,
  interactive,
  motion,
}: {
  readonly avatar: BotAvatarConfig;
  readonly effectiveState: BotAvatarVisualState;
  readonly size: number;
  readonly className?: string | undefined;
  readonly interactive?: boolean | undefined;
  readonly motion?: AvatarMotion | undefined;
}) {
  const resolved = resolveWinkfoldAvatarInput(avatar);
  const resolvedMotion: AvatarMotion =
    motion ??
    (effectiveState === "thinking" ||
    effectiveState === "working" ||
    effectiveState === "done" ||
    effectiveState === "alert"
      ? "always"
      : "hover");
  const resolvedInteractive = interactive ?? (motion !== "off" && size >= 24);
  // Leave `reaction` undefined when idle so @winkfold/avatars `profiles` keeps interactive reactions.
  const reaction: ProfileReaction | undefined =
    effectiveState === "thinking" || effectiveState === "working"
      ? "curious"
      : effectiveState === "done"
        ? "delight"
        : undefined;

  const badgeDotClass =
    effectiveState === "alert"
      ? "bg-warning"
      : effectiveState === "error"
        ? "bg-destructive"
        : effectiveState === "thinking" || effectiveState === "working"
          ? "bg-info"
          : effectiveState === "done"
            ? "bg-success"
            : effectiveState === "notify"
              ? "bg-primary"
              : null;
  const activeRingClass =
    effectiveState === "thinking" || effectiveState === "working"
      ? "ring-1 ring-info/40"
      : effectiveState === "alert"
        ? "ring-1 ring-warning/50"
        : effectiveState === "error"
          ? "ring-1 ring-destructive/50"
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
        effectiveState === "sleep" && "opacity-70",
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
        {...(reaction !== undefined ? { reaction } : {})}
        shape={resolved.shape}
        size={size}
        {...(resolved.src !== undefined ? { src: resolved.src } : {})}
        title={false}
        variant={resolved.variant}
      />
      {badgeDotClass ? (
        <span
          className={cn(
            "pointer-events-none absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-background transition-opacity",
            badgeDotClass,
          )}
          style={{ width: dotSize, height: dotSize }}
        />
      ) : null}
    </span>
  );
}

export function BotAvatar({
  avatar,
  state = "idle",
  celebrateOnIdle = true,
  size = 28,
  className,
  interactive,
  motion,
  pointerContainerRef,
  showAura,
}: BotAvatarProps) {
  const effectiveState = useEffectiveAvatarState(state, celebrateOnIdle);

  if (avatar.kind === "living" || avatar.kind === "bloub") {
    return (
      <LivingBotAvatar
        avatar={avatar}
        className={className}
        effectiveState={effectiveState}
        interactive={interactive}
        motion={!celebrateOnIdle && effectiveState === "done" ? "off" : motion}
        pointerContainerRef={pointerContainerRef}
        showAura={showAura}
        size={size}
      />
    );
  }

  return (
    <WinkfoldBotAvatar
      avatar={avatar}
      className={className}
      effectiveState={effectiveState}
      interactive={interactive}
      motion={motion}
      size={size}
    />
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
  readonly members: ReadonlyArray<
    Pick<BotProfile, "name" | "avatar"> & { readonly state?: BotAvatarVisualState }
  >;
  readonly size?: number;
  readonly max?: number;
  readonly overlap?: number;
  readonly ringColor?: string;
  readonly ringWidth?: number;
  readonly interactive?: boolean;
  readonly motion?: AvatarMotion;
  readonly className?: string;
}) {
  const visible = members.slice(0, max);
  const overflowCount = Math.max(0, members.length - visible.length);
  const resolvedOverlap = overlap ?? Math.round(size * 0.3);
  const seenKeys = new Map<string, number>();
  const keyedVisible = visible.map((member) => {
    const baseKey = `${member.name}:${avatarSignature(member.avatar)}`;
    const count = seenKeys.get(baseKey) ?? 0;
    seenKeys.set(baseKey, count + 1);
    return {
      member,
      key: count === 0 ? baseKey : `${baseKey}#${count}`,
    };
  });

  return (
    <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center", className)}>
      {keyedVisible.map(({ member, key }, position) => {
        const isLiving = member.avatar.kind === "living" || member.avatar.kind === "bloub";
        return (
          <span
            className={cn(
              "relative inline-flex shrink-0 items-center justify-center",
              isLiving ? "overflow-visible" : "rounded-full bg-background",
            )}
            key={key}
            style={{
              marginLeft: position > 0 ? -resolvedOverlap : 0,
              boxShadow:
                !isLiving && ringWidth > 0 ? `0 0 0 ${ringWidth}px ${ringColor}` : undefined,
              zIndex: member.state && member.state !== "idle" ? visible.length + 1 : position + 1,
            }}
          >
            <BotAvatar
              avatar={member.avatar}
              interactive={interactive}
              motion={motion}
              showAura={false}
              size={size}
              state={member.state ?? "idle"}
            />
          </span>
        );
      })}
      {overflowCount > 0 ? (
        <span
          className="relative inline-flex shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground tabular-nums"
          style={{
            width: size,
            height: size,
            marginLeft: -resolvedOverlap,
            boxShadow: ringWidth > 0 ? `0 0 0 ${ringWidth}px ${ringColor}` : undefined,
            fontSize: Math.max(9, Math.round(size * 0.38)),
            zIndex: visible.length + 2,
          }}
        >
          +{overflowCount}
        </span>
      ) : null}
    </span>
  );
}
