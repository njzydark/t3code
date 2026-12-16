import {
  BotError,
  type BotId,
  type BotProfile,
  type BotRoom,
  type BotRoomId,
  type BotRoomMessage,
  BotRoomMessageId,
  type BotSendRoomMessageInput,
  type BotSendRoomMessageResult,
  CommandId,
  IsoDateTime,
  MessageId,
  type ProjectId,
  type RunId,
  ThreadId,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import {
  type BotRoomSettlementResult,
  extractMentionedBots,
  hasActiveBotChildWork,
} from "./BotExecutionBridge.ts";
import * as BotStore from "./BotStore.ts";
import * as BotWorkspaceService from "./BotWorkspaceService.ts";

const ROOM_TRANSCRIPT_LIMIT = 12;

/** Deterministic persistent thread shared by one bot inside one group room across turns. */
export function botRoomThreadId(roomId: BotRoomId, botId: BotId): ThreadId {
  return ThreadId.make(`bot-room:${roomId}:${botId}`);
}

export function resolveRoomTargetBots(input: {
  readonly text: string;
  readonly memberProfiles: ReadonlyArray<BotProfile>;
  readonly room: BotRoom;
  readonly excludeBotId?: BotId | undefined;
}): ReadonlyArray<BotProfile> {
  const mentioned = extractMentionedBots(input.text, input.memberProfiles, input.excludeBotId);
  if (mentioned.length > 0) return mentioned;
  // Auto-relay between bots only triggers on explicit @<BotName> mentions.
  if (input.excludeBotId !== undefined) return [];
  const enabledMembers = input.memberProfiles.filter((p) => p.enabled);
  if (enabledMembers.length === 0) return [];
  const defaultBot =
    input.room.defaultBotId !== null
      ? enabledMembers.find((p) => p.id === input.room.defaultBotId)
      : undefined;
  return [defaultBot ?? enabledMembers[0]!];
}

/**
 * Selects only the room messages that occurred after `targetBotId`'s last completed/running message
 * so a persistent room thread receives incremental deltas instead of repeating full history.
 */
export function selectDeltaRoomTranscript(
  recentMessages: ReadonlyArray<BotRoomMessage>,
  targetBotId: BotId,
): ReadonlyArray<BotRoomMessage> {
  let lastOwnIndex = -1;
  for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
    const msg = recentMessages[i]!;
    if (msg.senderKind === "bot" && msg.senderBotId === targetBotId) {
      lastOwnIndex = i;
      break;
    }
  }
  const slice = lastOwnIndex >= 0 ? recentMessages.slice(lastOwnIndex + 1) : recentMessages;
  return slice
    .filter((m) => m.status === "completed" && m.text.trim().length > 0)
    .slice(-ROOM_TRANSCRIPT_LIMIT);
}

export function buildRoomPrompt(input: {
  readonly room: BotRoom;
  readonly memberProfiles: ReadonlyArray<BotProfile>;
  readonly targetProfile: BotProfile;
  readonly recentMessages: ReadonlyArray<BotRoomMessage>;
  readonly speakerLabel: string;
  readonly body: string;
  readonly hopDepth: number;
  readonly isFollowup: boolean;
}): string {
  const memberNames = input.memberProfiles
    .filter((p) => p.enabled)
    .map((p) => `@${p.name}`)
    .join(", ");
  const safeRoomName = input.room.name.replace(/[|\r\n]/g, " ").trim() || "Group Room";
  const parts: string[] = [];

  if (!input.isFollowup && input.targetProfile.systemPromptPrefix?.trim()) {
    parts.push(
      `[bot_instructions]\n${input.targetProfile.systemPromptPrefix.trim()}\n[/bot_instructions]`,
    );
  }

  parts.push(
    `[bot_room | room: ${safeRoomName} | members: ${memberNames} | hop: ${input.hopDepth}/${input.room.maxRelayHops}]`,
  );

  if (!input.isFollowup) {
    const otherMembers = input.memberProfiles
      .filter((p) => p.enabled && p.id !== input.targetProfile.id)
      .map((p) => `@${p.name}`);
    const ruleLines = [
      `You are "${input.targetProfile.name}" participating in the multi-bot group room "${safeRoomName}".`,
      otherMembers.length > 0
        ? `Other bots in this room: ${otherMembers.join(", ")}. Mention another bot with @Name only when you want them to reply next (max relay hops: ${input.room.maxRelayHops}).`
        : "Reply clearly and concisely to the user.",
      ...(input.room.groupSoul?.trim() ? ["", input.room.groupSoul.trim()] : []),
    ];
    parts.push(`[room_rules]\n${ruleLines.join("\n")}\n[/room_rules]`);
  }

  const transcriptEntries = input.isFollowup
    ? selectDeltaRoomTranscript(input.recentMessages, input.targetProfile.id)
    : input.recentMessages
        .filter((m) => m.status === "completed" && m.text.trim().length > 0)
        .slice(-ROOM_TRANSCRIPT_LIMIT);
  if (transcriptEntries.length > 0) {
    const lines = transcriptEntries.map(
      (m) => `- ${m.senderLabel}: ${m.text.trim().slice(0, 600)}`,
    );
    parts.push(`[room_transcript]\n${lines.join("\n")}\n[/room_transcript]`);
  }

  parts.push(`${input.speakerLabel}: ${input.body.trim()}`);
  return parts.join("\n\n");
}

export function makeBotRoomCoordinator(input: {
  readonly store: BotStore.BotStore["Service"];
  readonly workspace: BotWorkspaceService.BotWorkspaceService["Service"];
  readonly launches: ThreadLaunch.ThreadLaunchService["Service"];
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly resolveBotToolOverrides: (
    profile: BotProfile,
    projectId: ProjectId,
  ) => Effect.Effect<ThreadToolOverrides | undefined>;
  readonly onSnapshotChanged: () => Effect.Effect<void>;
}) {
  const {
    store,
    workspace,
    launches,
    threads,
    projections,
    resolveBotToolOverrides,
    onSnapshotChanged,
  } = input;

  const dispatchBotReply = Effect.fn("BotRoomCoordinator.dispatchBotReply")(function* (params: {
    readonly room: BotRoom;
    readonly memberProfiles: ReadonlyArray<BotProfile>;
    readonly targetProfile: BotProfile;
    readonly recentMessages: ReadonlyArray<BotRoomMessage>;
    readonly speakerLabel: string;
    readonly body: string;
    readonly hopDepth: number;
    readonly nowIso: IsoDateTime;
  }): Effect.fn.Return<BotRoomMessage> {
    const ws = yield* workspace
      .ensureWorkspace({
        botId: params.targetProfile.id,
        name: params.targetProfile.name,
        existingProjectId: params.targetProfile.workspaceProjectId,
      })
      .pipe(
        Effect.orElseSucceed(() => ({
          projectId: params.targetProfile.workspaceProjectId,
          workspaceRoot: workspace.workspacePath(params.targetProfile.id),
        })),
      );

    const threadId = botRoomThreadId(params.room.id, params.targetProfile.id);
    const existingShell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const isFollowup = existingShell !== null && existingShell.deletedAt === null;

    const messageId = BotRoomMessageId.make(`rmsg:${yield* randomUuidV4}`);
    const pendingMessage: BotRoomMessage = {
      id: messageId,
      roomId: params.room.id,
      senderKind: "bot",
      senderBotId: params.targetProfile.id,
      senderLabel: params.targetProfile.name,
      text: "",
      dispatchedThreadId: threadId,
      status: "running",
      hopDepth: params.hopDepth,
      createdAt: params.nowIso,
      updatedAt: params.nowIso,
    };
    yield* store.upsertRoomMessage(pendingMessage).pipe(Effect.ignore);

    const promptText = buildRoomPrompt({
      room: params.room,
      memberProfiles: params.memberProfiles,
      targetProfile: params.targetProfile,
      recentMessages: params.recentMessages,
      speakerLabel: params.speakerLabel,
      body: params.body,
      hopDepth: params.hopDepth,
      isFollowup,
    });

    let dispatched: Result.Result<unknown, unknown>;
    if (isFollowup) {
      dispatched = yield* threads
        .sendToThread({
          projectId: existingShell.projectId,
          commandId: CommandId.make(`bot-room-turn:${yield* randomUuidV4}`),
          threadId,
          messageId: MessageId.make(`bot-room-msg:${yield* randomUuidV4}`),
          text: promptText,
          attachments: [],
          modelSelection: params.targetProfile.defaultModelSelection,
          mode: "queue",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(Effect.result);
    } else {
      const toolOverrides = yield* resolveBotToolOverrides(params.targetProfile, ws.projectId);
      dispatched = yield* launches
        .launch({
          commandId: CommandId.make(`bot-room-launch:${yield* randomUuidV4}`),
          threadId,
          projectId: ws.projectId,
          title: `${params.room.name} · ${params.targetProfile.name}`.slice(0, 80),
          titleRenamed: true,
          modelSelection: params.targetProfile.defaultModelSelection,
          runtimeMode: params.targetProfile.maxRuntimeMode,
          interactionMode: "default",
          ...(toolOverrides !== undefined ? { toolOverrides } : {}),
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId: MessageId.make(`bot-room-msg:${yield* randomUuidV4}`),
            text: promptText,
            attachments: [],
          },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(Effect.result);
    }

    if (Result.isFailure(dispatched)) {
      const failedMessage: BotRoomMessage = {
        ...pendingMessage,
        status: "failed",
        text: `Failed to start turn for ${params.targetProfile.name}: ${String(dispatched.failure)}`,
      };
      yield* store.upsertRoomMessage(failedMessage).pipe(Effect.ignore);
      return failedMessage;
    }

    return pendingMessage;
  });

  const sendUserMessage = Effect.fn("BotRoomCoordinator.sendUserMessage")(function* (
    sendInput: BotSendRoomMessageInput,
  ): Effect.fn.Return<BotSendRoomMessageResult, BotError> {
    const roomOpt = yield* store.getRoom(sendInput.roomId).pipe(
      Effect.tapError((cause) => Effect.logWarning("Failed to load bot room.", cause)),
      Effect.mapError(
        () => new BotError({ code: "internal", message: "Failed to load bot room." }),
      ),
    );
    if (Option.isNone(roomOpt)) {
      return yield* new BotError({
        code: "not_found",
        message: `Bot room ${sendInput.roomId} not found.`,
      });
    }
    const room = roomOpt.value;
    const allProfiles = yield* store.listProfiles().pipe(
      Effect.tapError((cause) => Effect.logWarning("Failed to list bot profiles.", cause)),
      Effect.mapError(
        () => new BotError({ code: "internal", message: "Failed to list bot profiles." }),
      ),
    );
    const memberSet = new Set(room.memberBotIds);
    const memberProfiles = allProfiles.filter((p) => memberSet.has(p.id));
    const targets = resolveRoomTargetBots({
      text: sendInput.text,
      memberProfiles,
      room,
    });
    if (targets.length === 0) {
      return yield* new BotError({
        code: "validation",
        message: "This room has no enabled member bots.",
      });
    }

    const existingMessages = yield* store
      .listRoomMessages(room.id, ROOM_TRANSCRIPT_LIMIT * 2)
      .pipe(Effect.orElseSucceed(() => [] as const));

    const now = yield* DateTime.now;
    const nowIso = IsoDateTime.make(DateTime.formatIso(now));
    const userMessage: BotRoomMessage = {
      id: BotRoomMessageId.make(`rmsg:${yield* randomUuidV4}`),
      roomId: room.id,
      senderKind: "user",
      senderBotId: null,
      senderLabel: "You",
      text: sendInput.text.trim(),
      dispatchedThreadId: null,
      status: "completed",
      hopDepth: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    yield* store.upsertRoomMessage(userMessage).pipe(
      Effect.tapError((cause) => Effect.logWarning("Failed to persist room message.", cause)),
      Effect.mapError(
        () => new BotError({ code: "internal", message: "Failed to persist room message." }),
      ),
    );

    const triggeredMessages: Array<BotRoomMessage> = [];
    for (let index = 0; index < targets.length; index += 1) {
      const targetProfile = targets[index]!;
      const replyIso = IsoDateTime.make(
        DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(now) + index + 1)),
      );
      const triggered = yield* dispatchBotReply({
        room,
        memberProfiles,
        targetProfile,
        recentMessages: existingMessages,
        speakerLabel: "User",
        body: userMessage.text,
        hopDepth: 0,
        nowIso: replyIso,
      });
      triggeredMessages.push(triggered);
    }

    yield* onSnapshotChanged().pipe(Effect.ignore);
    return {
      message: userMessage,
      triggeredBotIds: targets.map((t) => t.id),
      triggeredMessages,
    };
  });

  const handleThreadSettled = Effect.fn("BotRoomCoordinator.handleThreadSettled")(
    function* (params: {
      readonly threadId: ThreadId;
      readonly runId?: RunId;
      readonly outcome: "completed" | "failed" | "interrupted" | "cancelled";
      readonly text: string;
    }): Effect.fn.Return<BotRoomSettlementResult> {
      const msgOpt = yield* store
        .getRoomMessageByDispatchedThread(params.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(msgOpt)) return "ignored";

      const msg = msgOpt.value;
      if (msg.status !== "running") return "settled";

      // Defer settling the room bubble while this bot still has active dispatched child tasks
      // or subagents so run 2's final summary is not truncated by run 1.
      if (params.outcome === "completed") {
        const proj = yield* projections
          .getThreadProjection(params.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const stillHasActiveChildren = yield* hasActiveBotChildWork({
          threadId: params.threadId,
          projection: proj,
          settledRunId: params.runId,
          store,
          threads,
          onSnapshotChanged,
        });
        if (stillHasActiveChildren) {
          return "deferred";
        }
      }

      const nextStatus = params.outcome === "completed" ? "completed" : "failed";
      const settledIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const updated: BotRoomMessage = {
        ...msg,
        text:
          params.text.trim() ||
          (params.outcome === "completed" ? "(No text output)" : `Turn ${params.outcome}`),
        status: nextStatus,
        updatedAt: settledIso,
      };
      yield* store.upsertRoomMessage(updated).pipe(Effect.ignore);
      yield* onSnapshotChanged().pipe(Effect.ignore);

      if (params.outcome !== "completed" || params.text.trim().length === 0) {
        return "settled";
      }

      const roomOpt = yield* store
        .getRoom(msg.roomId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(roomOpt)) return "settled";
      const room = roomOpt.value;
      if (msg.hopDepth >= room.maxRelayHops) return "settled";

      const allProfiles = yield* store.listProfiles().pipe(Effect.orElseSucceed(() => [] as const));
      const memberSet = new Set(room.memberBotIds);
      const memberProfiles = allProfiles.filter((p) => memberSet.has(p.id));
      const relayTargets = resolveRoomTargetBots({
        text: params.text,
        memberProfiles,
        room,
        excludeBotId: msg.senderBotId ?? undefined,
      });
      if (relayTargets.length === 0) return "settled";

      const recentMessages = yield* store
        .listRoomMessages(room.id, ROOM_TRANSCRIPT_LIMIT * 2)
        .pipe(Effect.orElseSucceed(() => [] as const));
      // Exclude the just-settled relay message from transcript since it is passed as `body`.
      const priorMessages = recentMessages.filter((entry) => entry.id !== updated.id);
      const relayNow = yield* DateTime.now;
      for (let index = 0; index < relayTargets.length; index += 1) {
        const targetProfile = relayTargets[index]!;
        const replyIso = IsoDateTime.make(
          DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(relayNow) + index + 1)),
        );
        yield* dispatchBotReply({
          room,
          memberProfiles,
          targetProfile,
          recentMessages: priorMessages,
          speakerLabel: msg.senderLabel,
          body: updated.text,
          hopDepth: msg.hopDepth + 1,
          nowIso: replyIso,
        });
      }
      yield* onSnapshotChanged().pipe(Effect.ignore);
      return "settled";
    },
  );

  /** Reconciles room messages left stuck in `running` after a server restart or missed settlement. */
  const reconcileRoomMessages = Effect.fn("BotRoomCoordinator.reconcileRoomMessages")(function* (
    messages: ReadonlyArray<BotRoomMessage>,
  ): Effect.fn.Return<ReadonlyArray<BotRoomMessage>> {
    let changed = false;
    const next: Array<BotRoomMessage> = [];
    for (const msg of messages) {
      if (msg.status !== "running" || msg.dispatchedThreadId === null) {
        next.push(msg);
        continue;
      }
      const proj = yield* projections
        .getThreadProjection(msg.dispatchedThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      const latestRun = proj?.runs.at(-1) ?? null;
      const runStatus = latestRun?.status;
      const isStillActive =
        proj !== null &&
        proj.thread.deletedAt === null &&
        (runStatus === "queued" ||
          runStatus === "preparing" ||
          runStatus === "starting" ||
          runStatus === "running" ||
          runStatus === "waiting" ||
          (runStatus === "completed" &&
            (yield* hasActiveBotChildWork({
              threadId: msg.dispatchedThreadId,
              projection: proj,
              settledRunId: latestRun?.id,
              store,
              threads,
              onSnapshotChanged,
            }))));
      if (isStillActive) {
        next.push(msg);
        continue;
      }
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      let recoveredText = "";
      if (proj !== null && runStatus === "completed") {
        const latest = [...proj.messages]
          .reverse()
          .find((entry) => entry.role === "assistant" && entry.text.trim().length > 0);
        recoveredText = latest?.text.trim() ?? "";
      }
      const reconciled: BotRoomMessage = {
        ...msg,
        status: runStatus === "completed" && recoveredText.length > 0 ? "completed" : "failed",
        text:
          recoveredText.length > 0
            ? recoveredText
            : runStatus === "completed"
              ? "(No text output)"
              : "Turn interrupted",
        updatedAt: nowIso,
      };
      yield* store.upsertRoomMessage(reconciled).pipe(Effect.ignore);
      next.push(reconciled);
      changed = true;
    }
    if (changed) {
      yield* onSnapshotChanged().pipe(Effect.ignore);
    }
    return next;
  });

  return {
    sendUserMessage,
    handleThreadSettled,
    reconcileRoomMessages,
  };
}
