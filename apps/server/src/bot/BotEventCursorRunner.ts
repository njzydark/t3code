import type { OrchestrationV2DomainEvent, OrchestrationV2StoredEvent } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import type * as EventSink from "../orchestration-v2/EventSink.ts";
import type * as BotStore from "./BotStore.ts";

const BOT_DOMAIN_CURSOR_KEY = "bot-execution-bridge";
const CURSOR_FLUSH_EVENT_THRESHOLD = 128;
const EVENT_RETRY_MAX_ATTEMPTS = 5;
const EVENT_RETRY_BASE_DELAY_MS = 100;
const EVENT_RETRY_MAX_DELAY_MS = 1_000;
const STREAM_RESTART_BASE_DELAY_MS = 250;
const STREAM_RESTART_MAX_DELAY_MS = 30_000;

const boundedBackoffMs = (attempt: number, baseMs: number, maxMs: number): number =>
  Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));

const interruptCause = (cause: Cause.Cause<unknown>): Cause.Cause<never> =>
  Cause.fromReasons(cause.reasons.filter(Cause.isInterruptReason));

/**
 * Durable event consumer loop for Bot domain events:
 * - Persists `last_sequence` in `bot_event_cursor` so server restarts replay missed events.
 * - Retries transient per-event failures with bounded exponential backoff before skipping poison events.
 * - Restarts the underlying stream with bounded backoff if the stream terminates unexpectedly.
 */
export const runDurableBotEventLoop = Effect.fn("BotEventCursorRunner.runDurableBotEventLoop")(
  function* <E>(input: {
    readonly store: BotStore.BotStore["Service"];
    readonly eventSink: Pick<EventSink.EventSinkV2["Service"], "latestSequence" | "stream">;
    readonly handleEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void, E>;
    readonly cursorKey?: string | undefined;
  }) {
    const cursorKey = input.cursorKey ?? BOT_DOMAIN_CURSOR_KEY;
    let persistedCursor = 0;

    const persistCursor = Effect.fnUntraced(function* (sequence: number) {
      if (sequence <= persistedCursor) return;
      const advanced = yield* input.store.advanceEventCursor(cursorKey, sequence).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Advancing bot domain event cursor failed", {
            cursorKey,
            sequence,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
      if (advanced !== null) {
        persistedCursor = Math.max(persistedCursor, advanced, sequence);
      }
    });

    const savedCursor = yield* input.store
      .getEventCursor(cursorKey)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Reading bot domain event cursor failed", { cursorKey, cause }).pipe(
            Effect.as(null),
          ),
        ),
      );
    persistedCursor = savedCursor ?? 0;

    let startAfter = savedCursor ?? 0;
    // Seed from log head on first run so existing historical events are not replayed as new turns.
    if (savedCursor === 0) {
      startAfter = yield* input.eventSink.latestSequence().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Reading latest event sequence for bot cursor failed", {
            cause,
          }).pipe(Effect.as(0)),
        ),
      );
      if (startAfter > 0) {
        yield* persistCursor(startAfter);
      }
    }

    const handleWithRetry = Effect.fnUntraced(function* (stored: OrchestrationV2StoredEvent) {
      for (let attempt = 1; ; attempt += 1) {
        const exit = yield* Effect.exit(input.handleEvent(stored.event));
        if (Exit.isSuccess(exit)) {
          return { skipped: false } as const;
        }
        if (Cause.hasInterrupts(exit.cause)) {
          return yield* Effect.failCause(interruptCause(exit.cause));
        }
        if (attempt >= EVENT_RETRY_MAX_ATTEMPTS) {
          yield* Effect.logWarning("Skipping poison bot domain event after retries exhausted", {
            sequence: stored.sequence,
            threadId: stored.event.threadId,
            eventType: stored.event.type,
            attempts: EVENT_RETRY_MAX_ATTEMPTS,
            cause: exit.cause,
          });
          return { skipped: true } as const;
        }
        const retryDelayMs = boundedBackoffMs(
          attempt,
          EVENT_RETRY_BASE_DELAY_MS,
          EVENT_RETRY_MAX_DELAY_MS,
        );
        yield* Effect.logWarning("Bot domain event handler failed; retrying", {
          sequence: stored.sequence,
          threadId: stored.event.threadId,
          eventType: stored.event.type,
          attempt,
          retryDelayMs,
          cause: exit.cause,
        });
        yield* Effect.sleep(Duration.millis(retryDelayMs));
      }
    });

    let seenCursor = startAfter;
    let unflushedCount = 0;

    yield* Effect.gen(function* () {
      let streamFailures = 0;
      while (true) {
        let progressed = false;
        const exit = yield* Effect.exit(
          Effect.suspend(() =>
            Stream.runForEach(input.eventSink.stream({ afterSequence: seenCursor }), (stored) =>
              Effect.gen(function* () {
                if (stored.sequence <= seenCursor) return;
                const outcome = yield* handleWithRetry(stored);
                progressed = true;
                seenCursor = Math.max(seenCursor, stored.sequence);
                const isHighValueEvent =
                  stored.event.type === "run.updated" ||
                  stored.event.type === "thread.deleted" ||
                  stored.event.type === "subagent.updated" ||
                  outcome.skipped;
                if (isHighValueEvent) {
                  unflushedCount = 0;
                  yield* persistCursor(seenCursor);
                  return;
                }
                unflushedCount += 1;
                if (unflushedCount >= CURSOR_FLUSH_EVENT_THRESHOLD) {
                  unflushedCount = 0;
                  yield* persistCursor(seenCursor);
                }
              }),
            ),
          ),
        );
        if (Exit.isSuccess(exit)) return;
        if (Cause.hasInterrupts(exit.cause)) {
          return yield* Effect.failCause(interruptCause(exit.cause));
        }
        unflushedCount = 0;
        yield* persistCursor(seenCursor);
        streamFailures = progressed ? 1 : streamFailures + 1;
        const retryDelayMs = boundedBackoffMs(
          streamFailures,
          STREAM_RESTART_BASE_DELAY_MS,
          STREAM_RESTART_MAX_DELAY_MS,
        );
        yield* Effect.logWarning("Bot durable event stream failed; restarting", {
          afterSequence: seenCursor,
          attempt: streamFailures,
          retryDelayMs,
          cause: exit.cause,
        });
        yield* Effect.sleep(Duration.millis(retryDelayMs));
      }
    }).pipe(Effect.ensuring(Effect.suspend(() => persistCursor(seenCursor))));
  },
);
