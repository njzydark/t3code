import {
  getLivingAvatarPalette,
  hashSeedToPhase,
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
import { useEffect, useId, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Circle,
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

import { useControlTheme } from "../../components/ui/useControlTheme";

interface BotAvatarProps {
  readonly avatar: BotAvatarConfig;
  readonly state?: BotAvatarVisualState;
  readonly size?: number;
  readonly interactive?: boolean;
  readonly showAura?: boolean;
}

const DONE_CELEBRATION_MS = 1_800;

function isBusyState(state: BotAvatarVisualState): boolean {
  return state === "thinking" || state === "working";
}

function useEffectiveAvatarState(state: BotAvatarVisualState): BotAvatarVisualState {
  const [prevState, setPrevState] = useState<BotAvatarVisualState>(state);
  const [celebratingDone, setCelebratingDone] = useState(false);

  if (prevState !== state) {
    setPrevState(state);
    if (isBusyState(prevState) && state === "idle") {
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

function LivingBotAvatarNative({
  avatar,
  effectiveState,
  size,
  interactive,
  showAura,
}: {
  readonly avatar: BotAvatarConfig;
  readonly effectiveState: BotAvatarVisualState;
  readonly size: number;
  readonly interactive: boolean;
  readonly showAura: boolean | undefined;
}) {
  const reactId = useId();
  const uid = reactId.replace(/:/g, "");
  const resolved = resolveLivingAvatarInput(avatar);
  const palette = getLivingAvatarPalette(resolved.palette);
  const budgetTier = resolveBudgetTier(size);
  const isMicro = budgetTier === "micro";
  const resolvedShowAura = showAura ?? !isMicro;
  const sampleCount = sampleCountForTier(budgetTier);

  const frame = sampleStaticLivingFrame({
    shape: resolved.shape,
    state: effectiveState,
    sampleCount,
    showAura: resolvedShowAura,
  });

  const scaleY = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const rotateDeg = useSharedValue(0);
  const boopSignRef = useRef(1);
  const prevVisualKeyRef = useRef(`${resolved.shape}:${resolved.palette}`);

  const shouldAnimate = effectiveState !== "idle" || size >= 36 || interactive;
  const phaseDelayMs = Math.round((hashSeedToPhase(resolved.seed) / (Math.PI * 2)) * 900);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives native UI-thread Reanimated physics for active states and hero previews while staying 0-work for idle list items
  useEffect(() => {
    cancelAnimation(scaleY);
    cancelAnimation(translateX);
    cancelAnimation(translateY);
    cancelAnimation(rotateDeg);

    if (!shouldAnimate) {
      scaleY.set(1);
      translateX.set(0);
      translateY.set(0);
      rotateDeg.set(0);
      return;
    }

    const easeInOut = Easing.inOut(Easing.sin);

    switch (effectiveState) {
      case "idle": {
        translateX.set(withSpring(0, { stiffness: 180, damping: 16 }));
        rotateDeg.set(withSpring(0, { stiffness: 180, damping: 16 }));
        scaleY.set(
          withDelay(
            phaseDelayMs,
            withRepeat(
              withSequence(
                withTiming(1.026, { duration: 1_450, easing: easeInOut }),
                withTiming(0.982, { duration: 1_450, easing: easeInOut }),
              ),
              -1,
              true,
            ),
          ),
        );
        translateY.set(
          withDelay(
            phaseDelayMs,
            withRepeat(
              withSequence(
                withTiming(-1.4, { duration: 1_450, easing: easeInOut }),
                withTiming(1.1, { duration: 1_450, easing: easeInOut }),
              ),
              -1,
              true,
            ),
          ),
        );
        break;
      }
      case "thinking": {
        translateX.set(withSpring(0, { stiffness: 180, damping: 16 }));
        scaleY.set(
          withRepeat(
            withSequence(
              withTiming(0.96, { duration: 1_050, easing: easeInOut }),
              withTiming(1.02, { duration: 1_050, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(-2.2, { duration: 1_150, easing: easeInOut }),
              withTiming(0.6, { duration: 1_150, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        rotateDeg.set(
          withRepeat(
            withSequence(
              withTiming(6, { duration: 1_300, easing: easeInOut }),
              withTiming(-2, { duration: 1_300, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        break;
      }
      case "working": {
        translateX.set(withSpring(0, { stiffness: 200, damping: 16 }));
        scaleY.set(
          withRepeat(
            withSequence(
              withTiming(1.055, { duration: 310, easing: easeInOut }),
              withTiming(0.945, { duration: 310, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(-3.2, { duration: 310, easing: easeInOut }),
              withTiming(0.5, { duration: 310, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        rotateDeg.set(
          withRepeat(
            withSequence(
              withTiming(4.5, { duration: 540, easing: easeInOut }),
              withTiming(-4.5, { duration: 540, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        break;
      }
      case "alert": {
        translateX.set(withSpring(0, { stiffness: 220, damping: 16 }));
        scaleY.set(
          withRepeat(
            withSequence(
              withTiming(1.06, { duration: 420, easing: easeInOut }),
              withTiming(0.98, { duration: 420, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(-3, { duration: 420, easing: easeInOut }),
              withTiming(0, { duration: 420, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        rotateDeg.set(
          withSequence(
            withTiming(5, { duration: 90 }),
            withTiming(-5, { duration: 90 }),
            withTiming(3, { duration: 90 }),
            withSpring(0, { stiffness: 220, damping: 16 }),
          ),
        );
        break;
      }
      case "notify": {
        translateX.set(withSpring(0, { stiffness: 180, damping: 16 }));
        scaleY.set(
          withRepeat(
            withSequence(
              withTiming(1.04, { duration: 680, easing: easeInOut }),
              withTiming(0.99, { duration: 680, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(-2.4, { duration: 680, easing: easeInOut }),
              withTiming(0.4, { duration: 680, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        rotateDeg.set(
          withRepeat(
            withSequence(
              withTiming(3.5, { duration: 900, easing: easeInOut }),
              withTiming(-3.5, { duration: 900, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        break;
      }
      case "done": {
        translateX.set(withSpring(0, { stiffness: 200, damping: 16 }));
        scaleY.set(
          withSequence(
            withTiming(0.86, { duration: 90 }),
            withSpring(1.1, { stiffness: 280, damping: 11 }),
            withSpring(1, { stiffness: 220, damping: 14 }),
          ),
        );
        translateY.set(
          withSequence(
            withTiming(-5, { duration: 160, easing: Easing.out(Easing.quad) }),
            withSpring(0, { stiffness: 220, damping: 12 }),
          ),
        );
        rotateDeg.set(
          withRepeat(
            withSequence(
              withTiming(4.5, { duration: 550, easing: easeInOut }),
              withTiming(-4.5, { duration: 550, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        break;
      }
      case "error": {
        scaleY.set(withSpring(0.93, { stiffness: 220, damping: 16 }));
        translateY.set(withSpring(1.8, { stiffness: 220, damping: 16 }));
        translateX.set(
          withSequence(
            withTiming(3.8, { duration: 55 }),
            withTiming(-3.8, { duration: 55 }),
            withTiming(2.6, { duration: 55 }),
            withTiming(-2.2, { duration: 55 }),
            withSpring(0, { stiffness: 240, damping: 15 }),
          ),
        );
        rotateDeg.set(
          withSequence(
            withTiming(-8, { duration: 80 }),
            withTiming(2, { duration: 80 }),
            withSpring(-5, { stiffness: 200, damping: 15 }),
          ),
        );
        break;
      }
      case "sleep": {
        translateX.set(withSpring(0, { stiffness: 160, damping: 16 }));
        scaleY.set(
          withRepeat(
            withSequence(
              withTiming(0.99, { duration: 1_900, easing: easeInOut }),
              withTiming(0.9, { duration: 1_900, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        translateY.set(
          withRepeat(
            withSequence(
              withTiming(2.8, { duration: 1_900, easing: easeInOut }),
              withTiming(1.2, { duration: 1_900, easing: easeInOut }),
            ),
            -1,
            true,
          ),
        );
        rotateDeg.set(withSpring(-5.5, { stiffness: 140, damping: 16 }));
        break;
      }
    }

    return () => {
      cancelAnimation(scaleY);
      cancelAnimation(translateX);
      cancelAnimation(translateY);
      cancelAnimation(rotateDeg);
    };
  }, [effectiveState, phaseDelayMs, rotateDeg, scaleY, shouldAnimate, translateX, translateY]);

  // Trigger a tactile spring pop whenever the user switches shape or palette in the editor.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays a short Reanimated spring feedback on shape/palette selection
  useEffect(() => {
    const nextKey = `${resolved.shape}:${resolved.palette}`;
    if (prevVisualKeyRef.current === nextKey) return;
    prevVisualKeyRef.current = nextKey;
    if (!shouldAnimate) return;
    scaleY.set(
      withSequence(
        withTiming(0.86, { duration: 75 }),
        withSpring(1, { stiffness: 280, damping: 13 }),
      ),
    );
  }, [resolved.palette, resolved.shape, scaleY, shouldAnimate]);

  const handleBoop = () => {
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
        { translateX: translateX.value },
        { translateY: translateY.value },
        { rotate: `${rotateDeg.value}deg` },
        { scaleX: sx },
        { scaleY: sy },
      ],
    };
  });

  const gradId = `t3la-g-${uid}`;
  const glossId = `t3la-gl-${uid}`;
  const eyeArcStrokeWidth = isMicro ? 4.4 : 3.8;
  const ringStroke = effectiveState === "error" ? "#EF4444" : "#F59E0B";

  const svgContent = (
    <Animated.View style={[{ width: size, height: size }, animatedStyle]}>
      <Svg height={size} viewBox="0 0 100 100" width={size}>
        <Defs>
          <RadialGradient
            cx={`${frame.gradCx.toFixed(1)}%`}
            cy={`${frame.gradCy.toFixed(1)}%`}
            fx={`${frame.gradFx.toFixed(1)}%`}
            fy={`${frame.gradFy.toFixed(1)}%`}
            id={gradId}
            r="60%"
          >
            <Stop offset="0%" stopColor={palette.light} />
            <Stop offset="56%" stopColor={palette.base} />
            <Stop offset="100%" stopColor={palette.deep} />
          </RadialGradient>
          {!isMicro ? (
            <LinearGradient id={glossId} x1="0%" x2="0%" y1="0%" y2="100%">
              <Stop offset="0%" stopColor="#FFFFFF" stopOpacity={0.46} />
              <Stop offset="100%" stopColor="#FFFFFF" stopOpacity={0} />
            </LinearGradient>
          ) : null}
        </Defs>

        {!isMicro ? (
          <Ellipse
            cx={50}
            cy={87}
            fill="rgba(0,0,0,0.22)"
            opacity={frame.shadowOpacity}
            rx={frame.shadowRx}
            ry={4.5}
          />
        ) : null}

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
          {!isMicro ? (
            <Ellipse
              cx={frame.glossCx}
              cy={frame.glossCy}
              fill={`url(#${glossId})`}
              origin="42, 31"
              rotation={-18}
              rx={22}
              ry={12}
            />
          ) : null}
          <Path
            d={frame.bodyPath}
            fill="none"
            stroke={palette.rim}
            strokeWidth={isMicro ? 1.5 : 1.25}
          />

          {frame.eyeL.mode === "arc" ? (
            <Path
              d={frame.eyeL.arcPath}
              fill="none"
              stroke={palette.eye}
              strokeLinecap="round"
              strokeWidth={eyeArcStrokeWidth}
            />
          ) : (
            <>
              <Rect
                fill={palette.eye}
                height={frame.eyeL.height}
                rx={frame.eyeL.rx}
                width={frame.eyeL.width}
                x={frame.eyeL.x}
                y={frame.eyeL.y}
              />
              {!isMicro && frame.eyeL.shineOpacity > 0.01 ? (
                <Circle
                  cx={frame.eyeL.shineX}
                  cy={frame.eyeL.shineY}
                  fill="#FFFFFF"
                  opacity={frame.eyeL.shineOpacity}
                  r={2.15}
                />
              ) : null}
            </>
          )}

          {frame.eyeR.mode === "arc" ? (
            <Path
              d={frame.eyeR.arcPath}
              fill="none"
              stroke={palette.eye}
              strokeLinecap="round"
              strokeWidth={eyeArcStrokeWidth}
            />
          ) : (
            <>
              <Rect
                fill={palette.eye}
                height={frame.eyeR.height}
                rx={frame.eyeR.rx}
                width={frame.eyeR.width}
                x={frame.eyeR.x}
                y={frame.eyeR.y}
              />
              {!isMicro && frame.eyeR.shineOpacity > 0.01 ? (
                <Circle
                  cx={frame.eyeR.shineX}
                  cy={frame.eyeR.shineY}
                  fill="#FFFFFF"
                  opacity={frame.eyeR.shineOpacity}
                  r={2.15}
                />
              ) : null}
            </>
          )}
        </G>

        {frame.fx.orbitOpacity > 0.01 ? (
          <G opacity={frame.fx.orbitOpacity}>
            <Circle
              cx={frame.fx.orbitDots[0].x}
              cy={frame.fx.orbitDots[0].y}
              fill={palette.light}
              r={3.2}
            />
            <Circle
              cx={frame.fx.orbitDots[1].x}
              cy={frame.fx.orbitDots[1].y}
              fill={palette.light}
              opacity={0.72}
              r={2.4}
            />
            <Circle
              cx={frame.fx.orbitDots[2].x}
              cy={frame.fx.orbitDots[2].y}
              fill={palette.light}
              opacity={0.45}
              r={1.8}
            />
          </G>
        ) : null}

        {frame.fx.doneSparksOpacity > 0.01 ? (
          <G opacity={frame.fx.doneSparksOpacity}>
            <G translateX={83} translateY={21}>
              <Path
                d="M0,-6 L1.5,-1.5 L6,0 L1.5,1.5 L0,6 L-1.5,1.5 L-6,0 L-1.5,-1.5 Z"
                fill="#FBBF24"
              />
            </G>
            <G scale={0.85} translateX={17} translateY={26}>
              <Path
                d="M0,-5 L1.2,-1.2 L5,0 L1.2,1.2 L0,5 L-1.2,1.2 L-5,0 L-1.2,-1.2 Z"
                fill={palette.light}
              />
            </G>
            <Circle cx={frame.fx.spark3Cx} cy={frame.fx.spark3Cy} fill="#FFFFFF" r={2} />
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
      </Svg>
    </Animated.View>
  );

  if (interactive) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={handleBoop}
        style={{ width: size, height: size, position: "relative" }}
      >
        {svgContent}
      </Pressable>
    );
  }

  return <View style={{ width: size, height: size, position: "relative" }}>{svgContent}</View>;
}

function WinkfoldBotAvatarNative({
  avatar,
  effectiveState,
  size,
}: {
  readonly avatar: BotAvatarConfig;
  readonly effectiveState: BotAvatarVisualState;
  readonly size: number;
}) {
  const { colors } = useControlTheme();
  const pulse = useSharedValue(1);
  const shouldPulse =
    effectiveState === "thinking" || effectiveState === "working" || effectiveState === "alert";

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
  size = 32,
  interactive = false,
  showAura,
}: BotAvatarProps) {
  const effectiveState = useEffectiveAvatarState(state);

  if (avatar.kind === "living" || avatar.kind === "bloub") {
    return (
      <LivingBotAvatarNative
        avatar={avatar}
        effectiveState={effectiveState}
        interactive={interactive}
        showAura={showAura}
        size={size}
      />
    );
  }

  return <WinkfoldBotAvatarNative avatar={avatar} effectiveState={effectiveState} size={size} />;
}
