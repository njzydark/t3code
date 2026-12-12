import {
  BotBindingId,
  BotChannel,
  BotChannelId,
  BotDeliveryId,
  BotId,
  BotPairingId,
  BotProfile,
  BotSenderTrust,
  EnvironmentId,
  IsoDateTime,
  ModelSelection,
  ProjectId,
  RuntimeMode,
  type ThreadId,
  isRuntimeModeAbove,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Scope from "effect/Scope";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";

import * as BotStore from "./BotStore.ts";
import {
  type BotChannelAdapter,
  type BotInboundAction,
  type BotInboundAttachment,
  type BotInboundMessage,
  type BotReplyTarget,
  formatSenderEnvelope,
} from "./ChannelAdapter.ts";

const PAIRING_TTL_MS = 10 * 60_000;
const STALE_ACTION_MAX_AGE_MS = 5 * 60_000;

export interface ParsedSlashCommand {
  readonly name:
    | "new"
    | "remember"
    | "project"
    | "model"
    | "mode"
    | "env"
    | "stop"
    | "status"
    | "help";
  readonly arg: string;
}

export function parseBotSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^\/(new|remember|project|model|mode|env|stop|status|help)(?:\s+([\s\S]*))?$/i.exec(
    trimmed,
  );
  if (!match) return null;
  return {
    name: match[1]!.toLowerCase() as ParsedSlashCommand["name"],
    arg: (match[2] ?? "").trim(),
  };
}

export interface BotRouterDispatchHooks {
  readonly getAdapter: (channelId: BotChannelId) => BotChannelAdapter | undefined;
  readonly onSnapshotChanged: () => Effect.Effect<void>;
  readonly executeTurn: (input: {
    readonly profile: BotProfile;
    readonly channel: BotChannel;
    readonly adapter: BotChannelAdapter;
    readonly target: BotReplyTarget;
    readonly conversationKey: string;
    readonly deliveryId: BotDeliveryId;
    readonly senderTrust: BotSenderTrust;
    readonly senderDisplay: string;
    readonly promptText: string;
    readonly attachments: ReadonlyArray<BotInboundAttachment>;
    readonly existingBinding: Option.Option<BotStore.StoredBotSessionBinding>;
    readonly forceFreshThread?: boolean | undefined;
  }) => Effect.Effect<void>;
  readonly onBeforeAutoRollover?: (
    botId: BotId,
    threadId: ThreadId,
    dateIso: string,
  ) => Effect.Effect<void>;
  readonly handleSlashCommand: (input: {
    readonly command: ParsedSlashCommand;
    readonly profile: BotProfile;
    readonly channel: BotChannel;
    readonly adapter: BotChannelAdapter;
    readonly target: BotReplyTarget;
    readonly conversationKey: string;
    readonly senderTrust: BotSenderTrust;
    readonly existingBinding: Option.Option<BotStore.StoredBotSessionBinding>;
  }) => Effect.Effect<void>;
  readonly handleAction: (input: {
    readonly action: BotInboundAction;
    readonly channel: BotChannel;
    readonly profile: BotProfile;
    readonly trust: BotSenderTrust;
  }) => Effect.Effect<{ readonly accepted: boolean; readonly message: string }>;
}

interface PendingDebounceBucket {
  readonly key: string;
  readonly messages: Array<BotInboundMessage>;
  readonly deliveryIds: Array<BotDeliveryId>;
  readonly primaryDeliveryId: BotDeliveryId;
  fiber: Fiber.Fiber<void, never> | null;
}

const generateSixDigitCode = Random.nextIntBetween(100_000, 1_000_000).pipe(Effect.map(String));

function isImChannelConfig(
  config: BotChannel["config"],
): config is Extract<BotChannel["config"], { readonly kind: "feishu" | "telegram" }> {
  return config.kind === "feishu" || config.kind === "telegram";
}

export function resolveSenderTrust(
  channel: BotChannel,
  senderId: string,
  chatId: string,
  chatKind: "direct" | "group" | "api",
): BotSenderTrust | "denied" {
  if (!isImChannelConfig(channel.config)) {
    return "owner";
  }
  const userAllowed = channel.config.allowedUserIds.includes(senderId);
  if (userAllowed) return "owner";
  if (chatKind === "group" && channel.config.allowedChatIds.includes(chatId)) {
    return "guest";
  }
  return "denied";
}

export function effectiveRuntimeModeCeiling(input: {
  readonly profileMax: RuntimeMode;
  readonly channel: BotChannel;
  readonly chatKind: "direct" | "group" | "api";
  readonly policyCeiling?: RuntimeMode | undefined;
}): RuntimeMode {
  let mode: RuntimeMode = input.profileMax;
  if (input.chatKind === "group" && isImChannelConfig(input.channel.config)) {
    if (isRuntimeModeAbove(mode, input.channel.config.groupMaxRuntimeMode)) {
      mode = input.channel.config.groupMaxRuntimeMode;
    }
  }
  if (input.policyCeiling !== undefined && isRuntimeModeAbove(mode, input.policyCeiling)) {
    mode = input.policyCeiling;
  }
  return mode;
}

function shouldAutoRolloverBinding(
  binding: BotStore.StoredBotSessionBinding,
  profile: BotProfile,
  nowMs: number,
): boolean {
  const { autoRolloverIdleHours, autoRolloverMaxTurns } = profile.sessionPolicy;
  if (autoRolloverIdleHours === null && autoRolloverMaxTurns === null) return false;
  const lastActiveMs = Date.parse(binding.lastActiveAt);
  const idleExceeded =
    autoRolloverIdleHours !== null &&
    Number.isFinite(lastActiveMs) &&
    nowMs - lastActiveMs >= autoRolloverIdleHours * 3_600_000;
  const turnsExceeded = autoRolloverMaxTurns !== null && binding.turnCount >= autoRolloverMaxTurns;
  if (autoRolloverIdleHours !== null && autoRolloverMaxTurns !== null) {
    return idleExceeded && turnsExceeded;
  }
  return idleExceeded || turnsExceeded;
}

export function makeBotRouter(input: {
  readonly store: BotStore.BotStore["Service"];
  readonly scope: Scope.Scope;
  readonly hooks: BotRouterDispatchHooks;
}) {
  const { store, scope, hooks } = input;
  const debounceBuckets = new Map<string, PendingDebounceBucket>();

  const flushBucket = Effect.fn("BotRouter.flushBucket")(function* (bucketKey: string) {
    const bucket = debounceBuckets.get(bucketKey);
    if (!bucket) return;
    debounceBuckets.delete(bucketKey);

    const first = bucket.messages[0];
    if (!first) return;
    const channelOpt = yield* store
      .getChannel(first.channelId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(channelOpt) || !channelOpt.value.enabled) return;
    const channel = channelOpt.value;
    const profileOpt = yield* store
      .getProfile(channel.botId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(profileOpt) || !profileOpt.value.enabled) return;
    const profile = profileOpt.value;
    const adapter = hooks.getAdapter(channel.id);
    if (!adapter) return;

    const trust = resolveSenderTrust(channel, first.sender.id, first.chatId, first.chatKind);
    if (trust === "denied") return;

    const ownerUserId = isImChannelConfig(channel.config)
      ? channel.config.allowedUserIds[0]
      : undefined;
    const target: BotReplyTarget = {
      channelId: channel.id,
      chatId: first.chatId,
      chatKind: first.chatKind,
      replyContext: first.replyContext,
      ...(ownerUserId !== undefined ? { ownerTargetChatId: ownerUserId } : {}),
    };

    const existingBindingOpt = yield* store
      .getActiveBindingByConversation(channel.id, first.conversationKey)
      .pipe(Effect.orElseSucceed(() => Option.none()));

    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    let effectiveBinding = existingBindingOpt;
    let rolledOver = false;
    if (
      Option.isSome(existingBindingOpt) &&
      shouldAutoRolloverBinding(existingBindingOpt.value, profile, nowMs)
    ) {
      if (hooks.onBeforeAutoRollover !== undefined) {
        yield* hooks
          .onBeforeAutoRollover(profile.id, existingBindingOpt.value.threadId, nowIso)
          .pipe(Effect.ignore);
      }
      yield* store.archiveBinding(existingBindingOpt.value.id).pipe(Effect.ignore);
      if (first.chatKind === "direct") yield* hooks.onSnapshotChanged();
      effectiveBinding = Option.none();
      rolledOver = true;
    }

    let recentContext: ReadonlyArray<{
      readonly senderName: string;
      readonly text: string;
      readonly occurredAtIso?: string | undefined;
    }> = [];
    if (
      Option.isNone(effectiveBinding) &&
      first.chatKind === "group" &&
      channel.config.kind === "feishu" &&
      channel.config.groupContextMessages > 0 &&
      adapter.fetchRecentContext !== undefined
    ) {
      recentContext = yield* adapter
        .fetchRecentContext(target, channel.config.groupContextMessages)
        .pipe(Effect.orElseSucceed(() => []));
    }

    const mergedBody = bucket.messages
      .map((m) => m.text.trim())
      .filter((t) => t.length > 0)
      .join("\n");
    const mergedAttachments = bucket.messages.flatMap((m) => m.attachments);
    const quotedText = bucket.messages.find((m) => m.quotedText)?.quotedText;
    const senderDisplay = first.sender.displayName ?? first.sender.id;

    const promptText = formatSenderEnvelope({
      channelKind: channel.kind,
      chatKind: first.chatKind,
      senderName: senderDisplay,
      senderId: first.sender.id,
      trust,
      quotedText,
      recentContext,
      body: mergedBody.length > 0 ? mergedBody : "[attachment]",
    });

    for (const extraDeliveryId of bucket.deliveryIds.slice(1)) {
      yield* store
        .updateDelivery({ id: extraDeliveryId, outcome: "coalesced" })
        .pipe(Effect.ignore);
    }

    yield* hooks.executeTurn({
      profile,
      channel,
      adapter,
      target,
      conversationKey: first.conversationKey,
      deliveryId: bucket.primaryDeliveryId,
      senderTrust: trust,
      senderDisplay,
      promptText,
      attachments: mergedAttachments,
      existingBinding: effectiveBinding,
      forceFreshThread: rolledOver,
    });
  });

  const handleInboundMessage = Effect.fn("BotRouter.handleInboundMessage")(function* (
    message: BotInboundMessage,
  ) {
    const now = yield* DateTime.now;
    const nowIso = IsoDateTime.make(DateTime.formatIso(now));
    const deliveryId = BotDeliveryId.make(`del:${yield* randomUuidV4}`);

    const recorded = yield* store
      .recordDeliveryIfNew({
        id: deliveryId,
        channelId: message.channelId,
        eventId: message.eventId,
        messageId: message.messageId,
        conversationKey: message.conversationKey,
        senderLabel: message.sender.displayName ?? message.sender.id,
        threadId: null,
        runId: null,
        replyMessageId: null,
        cardStatus: "none",
        outcome: "accepted",
        errorCode: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .pipe(Effect.orElseSucceed(() => ({ inserted: false, record: null })));

    if (!recorded.inserted) {
      return;
    }

    const channelOpt = yield* store
      .getChannel(message.channelId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(channelOpt) || !channelOpt.value.enabled) {
      yield* store.updateDelivery({ id: deliveryId, outcome: "ignored" }).pipe(Effect.ignore);
      return;
    }
    const channel = channelOpt.value;

    const profileOpt = yield* store
      .getProfile(channel.botId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(profileOpt) || !profileOpt.value.enabled) {
      yield* store.updateDelivery({ id: deliveryId, outcome: "ignored" }).pipe(Effect.ignore);
      return;
    }
    const profile = profileOpt.value;
    const adapter = hooks.getAdapter(channel.id);
    if (!adapter) {
      yield* store
        .updateDelivery({ id: deliveryId, outcome: "error", errorCode: "adapter_missing" })
        .pipe(Effect.ignore);
      return;
    }

    if (
      message.chatKind === "group" &&
      isImChannelConfig(channel.config) &&
      channel.config.groupRequireMention &&
      !message.mentionedBot
    ) {
      yield* store.updateDelivery({ id: deliveryId, outcome: "ignored" }).pipe(Effect.ignore);
      return;
    }

    const ownerUserId = isImChannelConfig(channel.config)
      ? channel.config.allowedUserIds[0]
      : undefined;
    const target: BotReplyTarget = {
      channelId: channel.id,
      chatId: message.chatId,
      chatKind: message.chatKind,
      replyContext: message.replyContext,
      ...(ownerUserId !== undefined ? { ownerTargetChatId: ownerUserId } : {}),
    };

    const trust = resolveSenderTrust(channel, message.sender.id, message.chatId, message.chatKind);
    if (trust === "denied") {
      if (
        isImChannelConfig(channel.config) &&
        channel.config.accessPolicy === "pairing_allowlist"
      ) {
        const targetKind = message.chatKind === "group" ? "chat" : "user";
        const externalId = targetKind === "chat" ? message.chatId : message.sender.id;
        const existingPending = yield* store
          .findPendingPairingForExternal(channel.id, externalId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        const pairing = Option.isSome(existingPending)
          ? existingPending.value
          : yield* Effect.gen(function* () {
              const pairSuffix = yield* randomUuidV4;
              const code = yield* generateSixDigitCode;
              return yield* store.createPairing({
                id: BotPairingId.make(`pair:${pairSuffix}`),
                channelId: channel.id,
                code,
                targetKind,
                externalId,
                displayName: message.sender.displayName ?? externalId,
                status: "pending",
                createdAt: nowIso,
                expiresAt: IsoDateTime.make(
                  DateTime.formatIso(DateTime.add(now, { milliseconds: PAIRING_TTL_MS })),
                ),
              });
            }).pipe(Effect.orElseSucceed(() => null));

        if (pairing !== null) {
          yield* hooks.onSnapshotChanged().pipe(Effect.ignore);
          const sent = yield* adapter
            .sendText(
              target,
              `尚未授权连接此 Bot。\n认领码：${pairing.code}（10 分钟内有效）\n请在 T3 Code 桌面端或移动端「Settings → Bots & Channels」中批准此配对请求。`,
            )
            .pipe(Effect.orElseSucceed(() => null));
          yield* store
            .updateDelivery(
              sent !== null
                ? { id: deliveryId, outcome: "pairing_sent", replyMessageId: sent.messageId }
                : { id: deliveryId, outcome: "error", errorCode: "pairing_reply_failed" },
            )
            .pipe(Effect.ignore);
          return;
        }
      }
      yield* store
        .updateDelivery({ id: deliveryId, outcome: "denied", errorCode: "not_in_allowlist" })
        .pipe(Effect.ignore);
      return;
    }

    // Enforce per-minute and daily quotas before dispatching.
    const oneMinuteAgo = DateTime.formatIso(DateTime.subtract(now, { minutes: 1 }));
    const recentCount = yield* store
      .countDeliveriesSince(channel.id, oneMinuteAgo)
      .pipe(Effect.orElseSucceed(() => 0));
    if (recentCount > profile.quotaPolicy.rateLimitPerMinute) {
      yield* store
        .updateDelivery({ id: deliveryId, outcome: "rate_limited", errorCode: "rate_limit_minute" })
        .pipe(Effect.ignore);
      yield* adapter.sendText(target, "请求过于频繁，请稍后再试。").pipe(Effect.ignore);
      return;
    }

    if (profile.quotaPolicy.dailyTurnLimit !== null) {
      const dayAgo = DateTime.formatIso(DateTime.subtract(now, { hours: 24 }));
      const dailyCount = yield* store
        .countDeliveriesSince(channel.id, dayAgo)
        .pipe(Effect.orElseSucceed(() => 0));
      if (dailyCount > profile.quotaPolicy.dailyTurnLimit) {
        yield* store
          .updateDelivery({ id: deliveryId, outcome: "rate_limited", errorCode: "daily_limit" })
          .pipe(Effect.ignore);
        yield* adapter
          .sendText(target, "今日配额已达上限，请联系管理员调整配额。")
          .pipe(Effect.ignore);
        return;
      }
    }

    // Slash commands execute immediately without debounce.
    const slash = parseBotSlashCommand(message.text);
    if (slash !== null) {
      const existingBinding = yield* store
        .getActiveBindingByConversation(channel.id, message.conversationKey)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      yield* store.updateDelivery({ id: deliveryId, outcome: "command" }).pipe(Effect.ignore);
      yield* hooks.handleSlashCommand({
        command: slash,
        profile,
        channel,
        adapter,
        target,
        conversationKey: message.conversationKey,
        senderTrust: trust,
        existingBinding,
      });
      return;
    }

    const debounceMs = profile.sessionPolicy.inboundDebounceMs;
    const bucketKey = `${channel.id}::${message.conversationKey}`;
    const existingBucket = debounceBuckets.get(bucketKey);

    if (existingBucket) {
      existingBucket.messages.push(message);
      existingBucket.deliveryIds.push(deliveryId);
      if (existingBucket.fiber) {
        yield* Fiber.interrupt(existingBucket.fiber).pipe(Effect.ignore);
      }
      existingBucket.fiber = yield* Effect.forkIn(scope)(
        Effect.sleep(Duration.millis(debounceMs)).pipe(
          Effect.andThen(flushBucket(bucketKey)),
          Effect.ignore,
        ),
      );
      return;
    }

    const bucket: PendingDebounceBucket = {
      key: bucketKey,
      messages: [message],
      deliveryIds: [deliveryId],
      primaryDeliveryId: deliveryId,
      fiber: null,
    };
    debounceBuckets.set(bucketKey, bucket);

    if (debounceMs <= 0) {
      yield* flushBucket(bucketKey);
      return;
    }

    bucket.fiber = yield* Effect.forkIn(scope)(
      Effect.sleep(Duration.millis(debounceMs)).pipe(
        Effect.andThen(flushBucket(bucketKey)),
        Effect.ignore,
      ),
    );
  });

  const handleInboundAction = Effect.fn("BotRouter.handleInboundAction")(function* (
    action: BotInboundAction,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    if (nowMs - action.occurredAtMs > STALE_ACTION_MAX_AGE_MS) {
      return { accepted: false, message: "该操作已过期，请在最新卡片中重试。" };
    }
    const channelOpt = yield* store
      .getChannel(action.channelId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(channelOpt) || !channelOpt.value.enabled) {
      return { accepted: false, message: "渠道未启用。" };
    }
    const channel = channelOpt.value;
    const profileOpt = yield* store
      .getProfile(channel.botId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(profileOpt) || !profileOpt.value.enabled) {
      return { accepted: false, message: "Bot 未启用。" };
    }
    const trust = resolveSenderTrust(channel, action.actorId, "", "direct");
    if (trust !== "owner" && trust !== "trusted") {
      return { accepted: false, message: "仅白名单机主可执行审批操作。" };
    }
    return yield* hooks.handleAction({
      action,
      channel,
      profile: profileOpt.value,
      trust,
    });
  });

  return {
    handleInboundMessage,
    handleInboundAction,
  };
}

export type { BotBindingId, BotId, EnvironmentId, ModelSelection, ProjectId };
