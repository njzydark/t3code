import {
  getLivingAvatarPalette,
  type LivingAvatarEyeFrame,
  LIVING_AVATAR_SVG_COLORS,
  resolveBudgetTier,
  sampleCountForTier,
  sampleStaticLivingFrame,
} from "@t3tools/bot-avatar";
import {
  resolveLivingAvatarInput,
  resolveWinkfoldAvatarInput,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import type { BotAvatar as BotAvatarConfig } from "@t3tools/contracts";
import { renderAvatarSvg } from "@winkfold/avatars/core";
import { useGT } from "gt-react-native";
import { use, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated as NativeAnimated,
  Pressable,
  StyleSheet,
  useAnimatedValue,
  View,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
  SvgXml,
  Text as SvgText,
} from "react-native-svg";

import {
  isAppActive,
  readReduceMotionEnabled,
  subscribeAppState,
  subscribeReduceMotion,
  useAppActive,
  useReduceMotionEnabled,
} from "../../lib/appState";
import { BotRowMotion } from "./botListMotion";
import { livingMotion } from "./livingMotion";
import { useControlTheme } from "../../components/ui/useControlTheme";

interface BotAvatarProps {
  readonly avatar: BotAvatarConfig;
  readonly state?: BotAvatarVisualState;
  readonly celebrateOnIdle?: boolean;
  readonly animated?: boolean;
  readonly size?: number;
  readonly interactive?: boolean;
  readonly showAura?: boolean;
}

const DONE_CELEBRATION_MS = 1_800;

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
    const timer = setTimeout(() => {
      setCelebratingDone(false);
    }, DONE_CELEBRATION_MS);
    return () => clearTimeout(timer);
  }, [celebratingDone]);

  return state === "idle" && celebratingDone ? "done" : state;
}

function InteractiveAvatar({
  children,
  size,
  shape,
  palette,
}: {
  readonly children: ReactNode;
  readonly size: number;
  readonly shape: string;
  readonly palette: string;
}) {
  const gt = useGT();
  const active = useAppActive();
  const reduced = useReduceMotionEnabled();
  const enabled = active && !reduced;
  const scaleY = useSharedValue(1);
  const translateY = useSharedValue(0);
  const rotateDeg = useSharedValue(0);
  const boopSignRef = useRef(1);
  const prevVisualKeyRef = useRef(`${shape}:${palette}`);
  // Trigger a tactile spring pop whenever the user switches shape or palette in the editor.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays a short Reanimated spring feedback on shape/palette selection
  useEffect(() => {
    const nextKey = `${shape}:${palette}`;
    if (prevVisualKeyRef.current === nextKey) return;
    prevVisualKeyRef.current = nextKey;
    if (!enabled) return;
    scaleY.set(
      withSequence(
        withTiming(0.86, { duration: 75 }),
        withSpring(1, { stiffness: 280, damping: 13 }),
      ),
    );
  }, [palette, shape, scaleY, enabled]);

  const handleBoop = () => {
    if (!enabled) return;
    boopSignRef.current = -boopSignRef.current;
    const tiltKick = boopSignRef.current * 9;
    scaleY.set(
      withSequence(
        withTiming(0.78, { duration: 70 }),
        withSpring(1, { stiffness: 290, damping: 11 }),
      ),
    );
    translateY.set(
      withSequence(
        withTiming(3.2, { duration: 70 }),
        withSpring(0, { stiffness: 260, damping: 12 }),
      ),
    );
    rotateDeg.set(
      withSequence(
        withTiming(tiltKick, { duration: 85 }),
        withSpring(0, { stiffness: 240, damping: 12 }),
      ),
    );
  };

  const animatedStyle = useAnimatedStyle(() => {
    const sy = Math.max(0.74, Math.min(1.28, scaleY.value));
    const sx = 1 / Math.sqrt(sy);
    return {
      transform: [
        { translateY: translateY.value },
        { rotate: `${rotateDeg.value}deg` },
        { scaleX: sx },
        { scaleY: sy },
      ],
    };
  });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Tap avatar to poke`}
      onPress={handleBoop}
      style={{ width: size, height: size }}
    >
      <Animated.View style={animatedStyle}>{children}</Animated.View>
    </Pressable>
  );
}

function observePreview(play: () => () => void) {
  let stop: (() => void) | undefined;
  function sync() {
    if (isAppActive() && !readReduceMotionEnabled()) {
      stop ??= play();
    } else {
      stop?.();
      stop = undefined;
    }
  }
  const unsubscribe = subscribeAppState(sync);
  const unsubscribeMotion = subscribeReduceMotion(sync);
  sync();
  return () => {
    unsubscribe();
    unsubscribeMotion();
    stop?.();
  };
}

function MovingLivingAvatar({
  body,
  light,
  eyes,
  size,
  state,
  seed,
}: {
  readonly body: ReactNode;
  readonly light: ReactNode;
  readonly eyes: ReactNode;
  readonly size: number;
  readonly state: BotAvatarVisualState;
  readonly seed: string;
}) {
  const observe = use(BotRowMotion) ?? observePreview;
  const progress = useAnimatedValue(0, { useNativeDriver: true });
  const motion = livingMotion(progress, state, seed, size);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach native playback to the row's viewport or the standalone preview
  useLayoutEffect(() => observe(motion.play), [motion, observe]);
  return (
    <NativeAnimated.View style={[{ width: size, height: size }, motion.body]}>
      <Svg height={size} viewBox="0 0 100 100" width={size}>
        {body}
      </Svg>
      <NativeAnimated.View style={[StyleSheet.absoluteFill, motion.gloss]}>
        <Svg height={size} viewBox="0 0 100 100" width={size}>
          {light}
        </Svg>
      </NativeAnimated.View>
      <NativeAnimated.View style={[StyleSheet.absoluteFill, motion.eyes]}>
        <Svg height={size} viewBox="0 0 100 100" width={size}>
          {eyes}
        </Svg>
      </NativeAnimated.View>
    </NativeAnimated.View>
  );
}

function LivingEye({
  eye,
  side,
  color,
  isMicro,
  state,
}: {
  readonly eye: LivingAvatarEyeFrame;
  readonly side: number;
  readonly color: string;
  readonly isMicro: boolean;
  readonly state: BotAvatarVisualState;
}) {
  if (eye.mode === "arc") {
    return (
      <Path
        d={eye.arcPath}
        fill="none"
        stroke={color}
        strokeLinecap="round"
        strokeWidth={isMicro ? 5.5 : 4.8}
      />
    );
  }
  if (state === "error") {
    return (
      <Path
        d={`M ${eye.cx - 5.5} ${eye.cy - side * 3.5} l 11 ${side * 7}`}
        stroke={color}
        strokeWidth={6.5}
        strokeLinecap="round"
      />
    );
  }
  const width = eye.width * (isMicro ? 1.2 : 1.08);
  const height =
    eye.height * (state === "notify" ? 0.82 : state === "thinking" && side < 0 ? 0.72 : 1.12);
  const tilt = state === "working" ? -side * 12 : state === "thinking" ? 7 : 0;
  return (
    <G rotation={tilt} originX={eye.cx} originY={eye.cy}>
      <Rect
        fill={color}
        height={height}
        rx={Math.min(width, height) / 2}
        width={width}
        x={eye.cx - width / 2}
        y={eye.cy - height / 2}
      />
      {!isMicro && eye.shineOpacity > 0.01 ? (
        <Circle
          cx={eye.shineX}
          cy={eye.shineY}
          fill={LIVING_AVATAR_SVG_COLORS.shine}
          opacity={eye.shineOpacity}
          r={2.5}
        />
      ) : null}
    </G>
  );
}

function LivingBotAvatarNative({
  avatar,
  animated,
  effectiveState,
  size,
  interactive,
  showAura,
}: {
  readonly avatar: BotAvatarConfig;
  readonly animated: boolean;
  readonly effectiveState: BotAvatarVisualState;
  readonly size: number;
  readonly interactive: boolean;
  readonly showAura: boolean | undefined;
}) {
  const observe = use(BotRowMotion);
  const reactId = useId();
  const uid = reactId.replace(/:/g, "");
  const resolved = resolveLivingAvatarInput(avatar);
  const palette = getLivingAvatarPalette(resolved.palette);
  const budgetTier = resolveBudgetTier(size);
  const isMicro = budgetTier === "micro";
  const isLightPalette = palette.id === "cream";
  const resolvedShowAura = showAura ?? !isMicro;
  const sampleCount = sampleCountForTier(budgetTier, resolved.shape);

  const frame = sampleStaticLivingFrame({
    shape: resolved.shape,
    state: effectiveState,
    sampleCount,
    showAura: resolvedShowAura,
  });

  const gradId = `t3la-g-${uid}`;
  const glossId = `t3la-gl-${uid}`;
  const glowId = `t3la-gw-${uid}`;
  const clipId = `t3la-cp-${uid}`;
  const ringStroke =
    effectiveState === "error"
      ? LIVING_AVATAR_SVG_COLORS.errorStroke
      : LIVING_AVATAR_SVG_COLORS.alertStroke;

  const body = (
    <>
      <Defs>
        <RadialGradient
          cx={`${frame.gradCx.toFixed(1)}%`}
          cy={`${frame.gradCy.toFixed(1)}%`}
          fx={`${frame.gradFx.toFixed(1)}%`}
          fy={`${frame.gradFy.toFixed(1)}%`}
          id={gradId}
          r="68%"
        >
          <Stop offset="0%" stopColor={palette.light} />
          <Stop offset="54%" stopColor={palette.base} />
          <Stop offset="100%" stopColor={palette.deep} />
        </RadialGradient>
        <ClipPath id={clipId}>
          <Path d={frame.bodyPath} />
        </ClipPath>
        {frame.fx.innerGlowOpacity > 0.01 ? (
          <RadialGradient cx="50%" cy="48%" id={glowId} r="50%">
            <Stop offset="0%" stopColor={palette.light} stopOpacity={0.85} />
            <Stop offset="65%" stopColor={palette.light} stopOpacity={0.22} />
            <Stop offset="100%" stopColor={palette.light} stopOpacity={0} />
          </RadialGradient>
        ) : null}
      </Defs>
      {frame.fx.alertRingOpacity > 0.01 ? (
        <Circle
          cx={50}
          cy={50}
          fill="none"
          opacity={frame.fx.alertRingOpacity}
          r={frame.fx.alertRingRadius}
          stroke={ringStroke}
          strokeWidth={2.4}
        />
      ) : null}

      {frame.fx.notifyRingOpacity > 0.01 ? (
        <Circle
          cx={50}
          cy={50}
          fill="none"
          opacity={frame.fx.notifyRingOpacity}
          r={frame.fx.notifyRingRadius}
          stroke={palette.light}
          strokeWidth={2.2}
        />
      ) : null}

      <G>
        <Path d={frame.bodyPath} fill={`url(#${gradId})`} />
        <G clipPath={`url(#${clipId})`}>
          {frame.fx.innerGlowOpacity > 0.01 ? (
            <Circle
              cx={50}
              cy={48}
              fill={`url(#${glowId})`}
              opacity={frame.fx.innerGlowOpacity}
              r={36}
            />
          ) : null}
          {isLightPalette ? (
            <Path
              d={frame.bodyPath}
              fill="none"
              stroke={LIVING_AVATAR_SVG_COLORS.lightPaletteInnerEdge}
              strokeWidth={2.2}
            />
          ) : null}
        </G>
      </G>
    </>
  );
  const light = (
    <>
      {!isMicro ? (
        <>
          <Defs>
            <ClipPath id={`${clipId}-light`}>
              <Path d={frame.bodyPath} />
            </ClipPath>
            <LinearGradient id={glossId} x1="0%" x2="0%" y1="0%" y2="100%">
              <Stop
                offset="0%"
                stopColor={LIVING_AVATAR_SVG_COLORS.gloss}
                stopOpacity={isLightPalette ? 0.27 : 0.4}
              />
              <Stop offset="100%" stopColor={LIVING_AVATAR_SVG_COLORS.gloss} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <G clipPath={`url(#${clipId}-light)`}>
            <Ellipse
              cx={frame.glossCx}
              cy={frame.glossCy}
              fill={`url(#${glossId})`}
              origin="38, 27"
              rotation={-22}
              rx={23}
              ry={12}
            />
          </G>
        </>
      ) : null}
      {frame.fx.doneSparksOpacity > 0.01 ? (
        <G opacity={frame.fx.doneSparksOpacity}>
          <G translateX={89} translateY={13}>
            <Path
              d="M0,-6 L1.5,-1.5 L6,0 L1.5,1.5 L0,6 L-1.5,1.5 L-6,0 L-1.5,-1.5 Z"
              fill={LIVING_AVATAR_SVG_COLORS.sparkGold}
            />
          </G>
          <G scale={0.85} translateX={11} translateY={19}>
            <Path
              d="M0,-5 L1.2,-1.2 L5,0 L1.2,1.2 L0,5 L-1.2,1.2 L-5,0 L-1.2,-1.2 Z"
              fill={palette.light}
            />
          </G>
        </G>
      ) : null}

      {frame.fx.zzzOpacity > 0.01 ? (
        <SvgText
          fill={palette.light}
          fontSize={11}
          fontWeight="700"
          opacity={frame.fx.zzzOpacity}
          x={frame.fx.zzzX}
          y={frame.fx.zzzY}
        >
          z
        </SvgText>
      ) : null}
    </>
  );

  const eyes = (
    <>
      <LivingEye
        eye={frame.eyeL}
        side={-1}
        color={palette.eye}
        isMicro={isMicro}
        state={effectiveState}
      />
      <LivingEye
        eye={frame.eyeR}
        side={1}
        color={palette.eye}
        isMicro={isMicro}
        state={effectiveState}
      />
    </>
  );
  const moving = animated && (observe || effectiveState !== "idle" || size >= 36 || interactive);
  const content = moving ? (
    <MovingLivingAvatar
      body={body}
      eyes={eyes}
      light={light}
      size={size}
      seed={`${resolved.seed}:${uid}`}
      state={effectiveState}
    />
  ) : (
    <Svg height={size} viewBox="0 0 100 100" width={size}>
      {body}
      {light}
      {eyes}
    </Svg>
  );
  return interactive ? (
    <InteractiveAvatar size={size} shape={resolved.shape} palette={resolved.palette}>
      {content}
    </InteractiveAvatar>
  ) : (
    content
  );
}

function WinkfoldBotAvatarNative({
  avatar,
  animated,
  effectiveState,
  size,
}: {
  readonly avatar: BotAvatarConfig;
  readonly animated: boolean;
  readonly effectiveState: BotAvatarVisualState;
  readonly size: number;
}) {
  const { colors } = useControlTheme();
  const pulse = useSharedValue(1);
  const shouldPulse =
    animated &&
    (effectiveState === "thinking" || effectiveState === "working" || effectiveState === "alert");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives a lightweight UI-thread opacity pulse only while the bot is actively working or awaiting input
  useEffect(() => {
    cancelAnimation(pulse);
    if (!shouldPulse) {
      pulse.set(1);
      return;
    }
    pulse.set(
      withRepeat(
        withSequence(
          withTiming(0.45, { duration: 750, easing: Easing.inOut(Easing.sin) }),
          withTiming(1, { duration: 750, easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
        true,
      ),
    );
    return () => {
      cancelAnimation(pulse);
      pulse.set(1);
    };
  }, [pulse, shouldPulse]);

  const badgeAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
  }));

  const resolved = resolveWinkfoldAvatarInput(avatar);
  const xml = renderAvatarSvg({
    ...(resolved.avatar !== undefined ? { avatar: resolved.avatar } : {}),
    ...(resolved.colors !== undefined ? { colors: resolved.colors } : {}),
    motion: "off",
    name: resolved.name,
    shape: resolved.shape,
    size,
    title: false,
    variant: resolved.variant,
  });

  const badgeColor =
    effectiveState === "alert"
      ? "#f59e0b"
      : effectiveState === "error"
        ? "#ef4444"
        : effectiveState === "thinking" || effectiveState === "working"
          ? "#3b82f6"
          : effectiveState === "done"
            ? "#22c55e"
            : effectiveState === "notify"
              ? "#3b82f6"
              : null;
  const dotSize = Math.max(7, Math.round(size * 0.28));
  const ringBorderColor = colors["--color-card"] ?? "#ffffff";

  return (
    <View
      style={{
        width: size,
        height: size,
        position: "relative",
        opacity: effectiveState === "sleep" ? 0.7 : 1,
      }}
    >
      <SvgXml height={size} width={size} xml={xml} />
      {badgeColor ? (
        <Animated.View
          style={[
            {
              position: "absolute",
              right: -1,
              bottom: -1,
              width: dotSize,
              height: dotSize,
              borderRadius: dotSize / 2,
              backgroundColor: badgeColor,
              borderWidth: 2,
              borderColor: ringBorderColor,
            },
            badgeAnimatedStyle,
          ]}
        />
      ) : null}
    </View>
  );
}

export function BotAvatar({
  avatar,
  state = "idle",
  celebrateOnIdle = true,
  animated = true,
  size = 32,
  interactive = false,
  showAura,
}: BotAvatarProps) {
  const observe = use(BotRowMotion);
  const effectiveState = useEffectiveAvatarState(state, animated && celebrateOnIdle);

  if (avatar.kind === "living" || avatar.kind === "bloub") {
    return (
      <LivingBotAvatarNative
        avatar={avatar}
        animated={animated}
        effectiveState={effectiveState}
        interactive={interactive}
        showAura={showAura}
        size={size}
      />
    );
  }

  return (
    <WinkfoldBotAvatarNative
      avatar={avatar}
      animated={animated && !observe}
      effectiveState={effectiveState}
      size={size}
    />
  );
}
