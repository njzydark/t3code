import { hashSeedToUint32, type LivingAvatarState } from "@t3tools/bot-avatar";
import { Animated } from "react-native";

// Position in the artwork's 100-unit viewBox. The eyes can move before the
// head turns, and the reflection brightens as the turn comes to rest.
type Pose = readonly [
  ms: number,
  lift: number,
  stretch: number,
  tilt: number,
  lookX: number,
  lookY: number,
  open: number,
  gloss: number,
];

const rest: Pose = [0, 0, 1, 0, 0, 0, 1, 1];
const poses: Record<LivingAvatarState, readonly Pose[]> = {
  idle: [
    rest,
    [700, -2, 1.035, 0, 0, 0, 1, 0.9],
    [840, -2, 1.035, 0, 9, -2, 1.04, 0.9],
    [1140, -1, 1, 5, 10, -2, 1, 0.7],
    [1750, 1, 0.98, 4, 10, -2, 1, 0.85],
    [1820, 1, 0.98, 4, 8, -1, 0.08, 0.85],
    [1920, 1, 0.98, 3, -6, 0, 1, 0.85],
    [2250, -1, 1.025, -4, -8, 0, 1, 1],
    [3050, -2, 1.04, -3, -8, 0, 1, 0.85],
    [3250, -2, 1.04, -3, 0, 0, 1, 0.85],
    [3850, 1, 0.98, 0, 0, 0, 1, 1],
    [4600, 0, 1, 0, 0, 0, 1, 1],
  ],
  thinking: [
    rest,
    [180, 0, 0.98, 0, 6, -6, 1.1, 1],
    [580, -4, 1.03, 10, 6, -6, 1.06, 0.65],
    [1200, -3, 0.98, 9, 6, -6, 0.88, 0.85],
    [1280, -3, 0.98, 9, 4, -4, 0.08, 0.85],
    [1430, -2, 0.96, 6, -12, -3, 1.14, 0.8],
    [1790, -5, 1.04, -9, -13, -4, 1, 1],
    [2450, -3, 0.97, -7, -13, -4, 0.9, 0.82],
    [2650, -3, 0.97, -6, 0, 0, 1, 0.82],
    [3050, 0, 1, 0, 0, 0, 1, 1],
  ],
  working: [
    rest,
    [130, 4, 0.84, -5, -12, 3, 0.64, 0.75],
    [290, -6, 1.14, -8, -13, -4, 1.12, 0.85],
    [435, -8, 1.04, -4, -10, -4, 1, 1],
    [560, -3, 1.07, 0, 5, 1, 1, 0.95],
    [685, 4, 0.85, 6, 7, 3, 0.57, 0.68],
    [840, -5, 1.13, 8, 7, -4, 1.16, 0.86],
    [985, -7, 1.03, 4, 5, -4, 1, 1],
    [1150, 1, 0.95, 0, 0, 0, 0.95, 0.9],
    [1250, 0, 1, 0, 0, 0, 1, 1],
  ],
  done: [
    rest,
    [130, 5, 0.8, -5, 0, 2, 0.8, 0.62],
    [285, -8, 1.16, 6, 0, -3, 1.16, 0.86],
    [410, -9, 1.03, 4, 0, -2, 1.12, 1],
    [580, 3, 0.89, -3, 0, 1, 0.9, 0.8],
    [755, -2, 1.055, 2, 0, -1, 1, 1],
    [970, 0, 1, 0, 0, 0, 1, 1],
  ],
  alert: [
    rest,
    [120, -4, 1.08, -7, -3, -3, 1.1, 0.75],
    [265, -5, 1.1, 6, 3, -3, 1.1, 1],
    [460, 1, 0.95, -2, 0, 1, 0.96, 0.85],
    [650, 0, 1, 0, 0, 0, 1, 1],
    [1700, 0, 1, 0, 0, 0, 1, 1],
  ],
  notify: [
    rest,
    [220, -2, 1.045, 0, 7, -4, 1.08, 0.82],
    [490, -3, 1.04, 6, 7, -4, 1, 1],
    [850, 0, 1, 0, 0, 0, 1, 1],
    [2100, 0, 1, 0, 0, 0, 1, 1],
  ],
  error: [
    rest,
    [90, 1, 0.95, -9, -5, 1, 1, 0.8],
    [200, 1, 0.94, 6, 5, 1, 1, 1],
    [330, 2, 0.93, -6, -3, 2, 0.9, 0.78],
    [625, 3, 0.94, -4, 0, 3, 1, 0.85],
  ],
  sleep: [rest, [1950, 3, 0.91, -6, 0, 2, 0.9, 0.65], [3900, 0, 1, 0, 0, 0, 1, 1]],
};

export function livingMotion(
  progress: Animated.Value,
  state: LivingAvatarState,
  seed: string,
  size: number,
) {
  const frames = poses[state];
  const last = frames.length - 1;
  const duration = frames[last]![0];
  const unit = size / 100;
  const hash = hashSeedToUint32(seed);
  const loop = state !== "done" && state !== "error";
  const pause = loop ? hash % Math.round(duration * 0.36) : 0;
  const inputRange = frames.map((_, i) => i);
  const track = (value: (pose: Pose) => number) =>
    progress.interpolate({ inputRange, outputRange: frames.map(value) });

  return {
    body: {
      transform: [
        { translateY: track((p) => p[1] * unit) },
        {
          rotate: progress.interpolate({
            inputRange,
            outputRange: frames.map((p) => `${p[3]}deg`),
          }),
        },
        { scaleX: track((p) => 1 / Math.sqrt(p[2])) },
        { scaleY: track((p) => p[2]) },
      ],
    },
    eyes: {
      transform: [
        { translateX: track((p) => p[4] * unit) },
        { translateY: track((p) => p[5] * unit) },
        { scaleX: track((p) => 1 - Math.abs(p[4]) * 0.012) },
        { scaleY: track((p) => p[6]) },
      ],
    },
    gloss: { opacity: track((p) => p[7]) },
    play() {
      progress.setValue(0);
      // Native timing samples this curve once at startup. No per-frame JS,
      // animated SVG props or Reanimated shadow-tree commits.
      const timing = Animated.timing(progress, {
        useNativeDriver: true,
        isInteraction: false,
        toValue: last,
        duration: duration + pause,
        easing(t) {
          const time = t * (duration + pause) - pause;
          if (time <= 0) return 0;
          const i = frames.findIndex((p) => p[0] >= time);
          const start = frames[i - 1]![0];
          const x = (time - start) / (frames[i]![0] - start);
          return (i - 1 + x * x * (3 - 2 * x)) / last;
        },
      });
      const animation = loop ? Animated.loop(timing) : timing;
      animation.start();
      return () => {
        animation.stop();
        progress.setValue(0);
      };
    },
  };
}
