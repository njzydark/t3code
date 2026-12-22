import {
  formatCompactRelativeTime,
  formatRelativeTimeSentence,
  msUntilRelativeTimeChange,
  type RelativeTimeSentence,
} from "@t3tools/client-runtime/relative-time";
import { useMessages } from "gt-react-native";
import { useSyncExternalStore } from "react";

// The React Compiler caches inline relativeTime calls on the timestamp alone.
export function useRelativeTime(timestamp: string, sentence?: RelativeTimeSentence) {
  const messages = useMessages();
  const subscribe = (onChange: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delayMs = msUntilRelativeTimeChange(timestamp);
      if (delayMs === null) return;
      timer = setTimeout(() => {
        onChange();
        schedule();
      }, delayMs);
    };
    schedule();
    return () => clearTimeout(timer);
  };
  const getSnapshot = () =>
    sentence
      ? formatRelativeTimeSentence(timestamp, sentence, messages)
      : formatCompactRelativeTime(timestamp, messages);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function RelativeTime(props: { timestamp: string; sentence?: RelativeTimeSentence }) {
  return useRelativeTime(props.timestamp, props.sentence);
}
