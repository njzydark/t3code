import {
  BotBindingId,
  BotChannel,
  BotChannelId,
  type BotCollaborationKind,
  BotDeliveryId,
  BotError,
  BotEscalationId,
  BotId,
  type BotMcpAskResult,
  type BotMcpPeerAskInput,
  type BotMcpPeerAskResult,
  BotProfile,
  BotSenderTrust,
  type ChatAttachment,
  ChatAttachmentId,
  CommandId,
  EnvironmentId,
  IsoDateTime,
  linkOriginIsFenced,
  MessageId,
  type MilestoneEvent,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2LinkOrigin,
  OrchestrationV2Subagent,
  ProjectId,
  RunId,
  type RuntimeMode,
  ThreadId,
  type ThreadToolOverrides,
  isProviderSendTurnSupportedImageMimeType,
  isRuntimeModeAbove,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";

import { attachmentFileExtension, createPendingAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { listAgentTools } from "../mcp/resolveAgentTools.ts";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import type * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type * as PeerForwarding from "../peer/PeerForwarding.ts";
import type * as PeerLinks from "../peer/PeerLinks.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { runDurableBotEventLoop } from "./BotEventCursorRunner.ts";
import {
  botChainKey,
  extractFinalAssistantText,
  extractMentionedBots,
  extractSessionRolloverHighlights,
  formatBotCollaborationEnvelope,
  hasActiveBotChildWork,
  isPermanentRemoteCollabFailure,
  MAX_BOT_COLLABORATION_HOPS,
  narrowRuntimeMode,
  parseBotCollaborationHeader,
  summarizeTurnItem,
} from "./BotExecutionHelpers.ts";
import { effectiveRuntimeModeCeiling } from "./BotRouter.ts";
import { makeBotSlashCommandHandler } from "./BotSlashCommands.ts";
import * as BotStore from "./BotStore.ts";
import * as BotWorkspaceService from "./BotWorkspaceService.ts";
import {
  type BotChannelAdapter,
  type BotInboundAction,
  type BotInboundAttachment,
  type BotMessageHandle,
  type BotReplyTarget,
  type BotToolActivity,
  redactOutboundGroupText,
} from "./ChannelAdapter.ts";

export {
  extractMentionedBots,
  formatBotCollaborationEnvelope,
  hasActiveBotChildWork,
  MAX_BOT_COLLABORATION_HOPS,
  narrowRuntimeMode,
  parseBotCollaborationHeader,
} from "./BotExecutionHelpers.ts";

const PROGRESS_THROTTLE_MS = 600;
const ESCALATION_TTL_MS = 30 * 60_000;
const REMOTE_COLLAB_WAIT_MS = 25_000;
const REMOTE_COLLAB_MAX_TRANSIENT_RETRIES = 20;
const MAX_LINEAGE_WALK_HOPS = 8;

interface ActiveTurnTracker {
  readonly deliveryId: BotDeliveryId;
  readonly channelId: BotChannelId;
  readonly botId: BotId;
  readonly bindingId: BotBindingId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly target: BotReplyTarget;
  readonly handle: BotMessageHandle | null;
  readonly startedAtMs: number;
  readonly modelLabel: string;
  previewText: string;
  recentTools: Array<BotToolActivity>;
  lastFlushAtMs: number;
  lastFlushSignature: string;
}

interface PendingApprovalTracker {
  readonly channelId: BotChannelId;
  readonly target: BotReplyTarget;
  readonly handle: BotMessageHandle;
}

export type BotRoomSettlementResult = "settled" | "deferred" | "ignored";

export function makeBotExecutionBridge(input: {
  readonly store: BotStore.BotStore["Service"];
  readonly workspace: BotWorkspaceService.BotWorkspaceService["Service"];
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly launches: ThreadLaunch.ThreadLaunchService["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly milestones: MilestoneHub.MilestoneHub["Service"];
  readonly projects: ProjectService.ProjectService["Service"];
  readonly providers: ProviderRegistry.ProviderRegistry["Service"];
  readonly settings: ServerSettings.ServerSettingsService["Service"];
  readonly managedPolicy: ManagedPolicy.ManagedPolicy["Service"];
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly scope: Scope.Scope;
  readonly getAdapter: (channelId: BotChannelId) => BotChannelAdapter | undefined;
  readonly onSnapshotChanged: () => Effect.Effect<void>;
  readonly eventSink?: EventSink.EventSinkV2["Service"] | undefined;
  readonly peerForwarding?: PeerForwarding.PeerForwarding["Service"] | undefined;
  readonly peerLinks?: PeerLinks.PeerLinks["Service"] | undefined;
  readonly localEnvironmentId?: EnvironmentId | undefined;
  readonly localEnvironmentLabel?: string | undefined;
  readonly onRoomThreadSettled?: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly outcome: "completed" | "failed" | "interrupted" | "cancelled";
    readonly text: string;
  }) => Effect.Effect<BotRoomSettlementResult>;
}) {
  const {
    store,
    workspace,
    threads,
    launches,
    projections,
    milestones,
    projects,
    providers,
    settings,
    managedPolicy,
    config,
    fs,
    path,
    scope,
    getAdapter,
    onSnapshotChanged,
    eventSink,
    peerForwarding,
    peerLinks,
    localEnvironmentId,
    localEnvironmentLabel,
  } = input;

  const activeTurnsByRun = new Map<RunId, ActiveTurnTracker>();
  const activeRunsByThread = new Map<ThreadId, RunId>();
  const finalizedRuns = new Set<RunId>();
  const activeFollowUpDispatchedThreads = new Set<ThreadId>();
  const approvalCards = new Map<string, PendingApprovalTracker>();
  const freshThreadConversationKeys = new Set<string>();
  const remoteCollabFollowers = new Map<
    ThreadId,
    { readonly token: symbol; readonly fiber: Fiber.Fiber<void> }
  >();

  const captureSessionHighlightsIntoMemory = Effect.fn(
    "BotExecutionBridge.captureSessionHighlightsIntoMemory",
  )(function* (botId: BotId, threadId: ThreadId, dateIso: string) {
    const proj = yield* projections
      .getThreadProjection(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (proj === null) return;
    const highlights = extractSessionRolloverHighlights(proj);
    if (highlights.length === 0) return;
    yield* workspace
      .recordSessionRolloverMemory({ botId, dateIso, highlights })
      .pipe(Effect.ignore);
  });

  const findMainWorkspaceThread = Effect.fn("BotExecutionBridge.findMainWorkspaceThread")(
    function* (workspaceProjectId: ProjectId, botId: BotId) {
      const [candidates, collaborationChildIds] = yield* Effect.all([
        projections
          .listActiveThreads(workspaceProjectId)
          .pipe(Effect.orElseSucceed(() => [] as const)),
        store
          .listCollaborationChildThreadIds(botId)
          .pipe(Effect.orElseSucceed(() => new Set<ThreadId>())),
      ]);
      let earliestHome: {
        readonly shell: NonNullable<Effect.Success<ReturnType<(typeof threads)["getThreadShell"]>>>;
        readonly createdAt: string;
      } | null = null;

      for (const candidate of candidates) {
        if (
          collaborationChildIds.has(candidate.id) ||
          String(candidate.id).startsWith("bot-room:") ||
          String(candidate.id).startsWith("bot-collab:")
        ) {
          continue;
        }
        const shell = yield* threads
          .getThreadShell(candidate.id)
          .pipe(Effect.orElseSucceed(() => null));
        if (!shell || shell.deletedAt !== null || shell.lineage.parentThreadId !== null) continue;
        const createdAt = DateTime.formatIso(shell.createdAt);
        if (earliestHome === null || createdAt < earliestHome.createdAt) {
          earliestHome = { shell, createdAt };
        }
      }
      return earliestHome?.shell ?? null;
    },
  );

  const persistInboundAttachments = Effect.fn("BotExecutionBridge.persistInboundAttachments")(
    function* (attachments: ReadonlyArray<BotInboundAttachment>) {
      if (attachments.length === 0) return [] as ReadonlyArray<ChatAttachment>;
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true }).pipe(Effect.ignore);
      const out: Array<ChatAttachment> = [];
      for (const att of attachments) {
        if (att.bytes.byteLength === 0) continue;
        const ext = attachmentFileExtension(att.name);
        const id = createPendingAttachmentId(ext);
        const targetPath = path.join(config.attachmentsDir, `${id}${ext}`);
        const written = yield* fs.writeFile(targetPath, att.bytes).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!written) continue;
        const isImage =
          att.kind === "image" && isProviderSendTurnSupportedImageMimeType(att.mimeType);
        out.push(
          isImage
            ? {
                type: "image",
                id: ChatAttachmentId.make(id),
                name: att.name.slice(0, 255),
                mimeType: att.mimeType.slice(0, 100),
                sizeBytes: att.bytes.byteLength,
              }
            : {
                type: "file",
                id: ChatAttachmentId.make(id),
                name: att.name.slice(0, 255),
                mimeType: att.mimeType.slice(0, 100),
                sizeBytes: att.bytes.byteLength,
              },
        );
      }
      return out;
    },
  );

  /** Translate BotProfile.tools into native ThreadToolOverrides so each Bot isolates its Skills & MCPs. */
  const resolveBotToolOverrides = Effect.fn("BotExecutionBridge.resolveBotToolOverrides")(
    function* (profile: BotProfile, projectId: ProjectId) {
      const mcpServers = profile.tools.mcpServerOverrides;
      if (profile.tools.skillPolicy !== "allowlist") {
        return Object.keys(mcpServers).length === 0
          ? undefined
          : ({ mcpServers } as ThreadToolOverrides);
      }
      const currentSettings = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const currentProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
      if (currentSettings === null) {
        return Object.keys(mcpServers).length === 0
          ? undefined
          : ({ mcpServers } as ThreadToolOverrides);
      }
      const listed = listAgentTools({
        settings: currentSettings,
        projectId,
        overrides: undefined,
        providers: currentProviders,
      });
      const allowedSet = new Set(profile.tools.allowedSkills.map((s) => s.toLowerCase()));
      const skills: Record<string, boolean> = {};
      for (const skill of listed.skills) {
        if (!allowedSet.has(skill.name.toLowerCase())) {
          skills[skill.name] = false;
        }
      }
      return {
        ...(Object.keys(mcpServers).length > 0 ? { mcpServers } : {}),
        ...(Object.keys(skills).length > 0 ? { skills } : {}),
      } satisfies ThreadToolOverrides;
    },
  );

  const formatForChannel = (target: BotReplyTarget, text: string): string =>
    target.chatKind === "group" ? redactOutboundGroupText(text) : text;

  const resolveLiveBindingForDispatched = Effect.fn(
    "BotExecutionBridge.resolveLiveBindingForDispatched",
  )(function* (entry: BotStore.StoredDispatchedThread) {
    if (entry.bindingId === null) {
      return Option.none<BotStore.StoredBotSessionBinding>();
    }
    const origOpt = yield* store
      .getBindingById(entry.bindingId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(origOpt)) {
      return Option.none<BotStore.StoredBotSessionBinding>();
    }
    if (origOpt.value.archivedAt === null) {
      return origOpt;
    }
    // After IM /new archives the old binding, follow the active binding for the exact same
    // (channelId, conversationKey) so DM tasks follow DM and group tasks stay in that group.
    return yield* store
      .getActiveBindingByConversation(origOpt.value.channelId, origOpt.value.conversationKey)
      .pipe(Effect.orElseSucceed(() => Option.none()));
  });

  const findRootBindingForThread = Effect.fn("BotExecutionBridge.findRootBindingForThread")(
    function* (
      threadId: ThreadId,
      parentThreadId: ThreadId | null,
    ): Effect.fn.Return<
      Option.Option<{
        readonly binding: BotStore.StoredBotSessionBinding;
        readonly isChild: boolean;
        readonly childEntry: BotStore.StoredDispatchedThread | null;
      }>
    > {
      const direct = yield* store
        .getActiveBindingByThread(threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(direct)) {
        return Option.some({ binding: direct.value, isChild: false, childEntry: null });
      }

      // Walk up dispatched / multi-hop bot collaboration chains to reach the originating IM binding.
      const visited = new Set<ThreadId>([threadId]);
      let cursor: ThreadId | null = threadId;
      let firstChildEntry: BotStore.StoredDispatchedThread | null = null;
      for (let step = 0; step < MAX_LINEAGE_WALK_HOPS && cursor !== null; step += 1) {
        const dispatched: Option.Option<BotStore.StoredDispatchedThread> = yield* store
          .getDispatchedThread(cursor)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isSome(dispatched)) {
          if (firstChildEntry === null) firstChildEntry = dispatched.value;
          const liveBinding = yield* resolveLiveBindingForDispatched(dispatched.value);
          if (Option.isSome(liveBinding)) {
            return Option.some({
              binding: liveBinding.value,
              isChild: true,
              childEntry: firstChildEntry,
            });
          }
          const next: ThreadId = dispatched.value.rootThreadId;
          if (visited.has(next)) break;
          visited.add(next);
          cursor = next;
          continue;
        }
        if (step === 0 && parentThreadId !== null && !visited.has(parentThreadId)) {
          const parentDirect = yield* store
            .getActiveBindingByThread(parentThreadId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(parentDirect)) {
            return Option.some({
              binding: parentDirect.value,
              isChild: true,
              childEntry: firstChildEntry,
            });
          }
          visited.add(parentThreadId);
          cursor = parentThreadId;
          continue;
        }
        break;
      }
      return Option.none();
    },
  );

  const buildReplyTarget = (
    channel: BotChannel,
    binding: BotStore.StoredBotSessionBinding,
  ): BotReplyTarget => {
    const ownerUserId =
      channel.config.kind === "feishu" || channel.config.kind === "telegram"
        ? channel.config.allowedUserIds[0]
        : undefined;
    const chatId = binding.replyContext?.chatId ?? binding.conversationKey;
    return {
      channelId: channel.id,
      chatId,
      chatKind: binding.chatKind,
      replyContext: binding.replyContext ?? {},
      ...(ownerUserId !== undefined ? { ownerTargetChatId: ownerUserId } : {}),
    };
  };

  const executeTurn = Effect.fn("BotExecutionBridge.executeTurn")(function* (exec: {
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
  }) {
    const now = yield* DateTime.now;
    const nowIso = IsoDateTime.make(DateTime.formatIso(now));
    const startedAtMs = yield* Clock.currentTimeMillis;

    // Respect per-bot max concurrent runs.
    let botActiveCount = 0;
    for (const active of activeTurnsByRun.values()) {
      if (active.botId === exec.profile.id) botActiveCount++;
    }
    if (botActiveCount >= exec.profile.quotaPolicy.maxConcurrentRuns) {
      yield* store
        .updateDelivery({
          id: exec.deliveryId,
          outcome: "rate_limited",
          errorCode: "max_concurrent_runs",
        })
        .pipe(Effect.ignore);
      yield* exec.adapter
        .sendText(exec.target, "当前并行任务已达上限，请稍后再试或使用 /stop 终止旧任务。")
        .pipe(Effect.ignore);
      return;
    }

    const policyCeiling = managedPolicy.document?.limits?.maxRuntimeMode;
    const modeCeiling = effectiveRuntimeModeCeiling({
      profileMax: exec.profile.maxRuntimeMode,
      channel: exec.channel,
      chatKind: exec.target.chatKind,
      policyCeiling,
    });

    const ensuredWs = yield* workspace
      .ensureWorkspace({
        botId: exec.profile.id,
        name: exec.profile.name,
        existingProjectId: exec.profile.workspaceProjectId,
      })
      .pipe(
        Effect.catch((err) =>
          Effect.logWarning("Bot workspace self-heal failed", {
            botId: exec.profile.id,
            cause: err,
          }).pipe(
            Effect.as({
              projectId: exec.profile.workspaceProjectId,
              workspaceRoot: workspace.workspacePath(exec.profile.id),
            }),
          ),
        ),
      );

    const bindingOpt = exec.existingBinding;
    const projectId =
      Option.isSome(bindingOpt) && bindingOpt.value.overrideProjectId !== null
        ? bindingOpt.value.overrideProjectId
        : ensuredWs.projectId;
    const modelSelection =
      Option.isSome(bindingOpt) && bindingOpt.value.overrideModelSelection !== null
        ? bindingOpt.value.overrideModelSelection
        : exec.profile.defaultModelSelection;
    let runtimeMode: RuntimeMode =
      Option.isSome(bindingOpt) && bindingOpt.value.overrideRuntimeMode !== null
        ? bindingOpt.value.overrideRuntimeMode
        : modeCeiling;
    if (isRuntimeModeAbove(runtimeMode, modeCeiling)) {
      runtimeMode = modeCeiling;
    }

    const persistedAttachments = yield* persistInboundAttachments(exec.attachments);
    const allProfiles = yield* store.listProfiles().pipe(Effect.orElseSucceed(() => [] as const));
    const mentionedBots = extractMentionedBots(exec.promptText, allProfiles, exec.profile.id);
    const mentionHint =
      mentionedBots.length > 0
        ? `[mentioned_bots: ${mentionedBots.map((b) => `${b.name} (${b.id})`).join(", ")} | collaborate with them via t3_bot_ask if the user is asking them]\n\n`
        : "";
    const fullPrompt =
      exec.profile.systemPromptPrefix && exec.profile.systemPromptPrefix.trim().length > 0
        ? `[bot_instructions]\n${exec.profile.systemPromptPrefix.trim()}\n[/bot_instructions]\n\n${mentionHint}${exec.promptText}`
        : `${mentionHint}${exec.promptText}`;

    const handle = yield* exec.adapter
      .startTurn(exec.target, "思考中…")
      .pipe(Effect.orElseSucceed(() => null));

    const commandId = CommandId.make(`bot-cmd:${yield* randomUuidV4}`);
    const messageId = MessageId.make(`bot-msg:${yield* randomUuidV4}`);

    const withModeLimit = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
      Effect.provideService(eff, DispatchModeLimit, {
        runtimeMode: modeCeiling,
        interactionMode: "default",
      });

    let threadId: ThreadId;
    let runId: RunId;
    let binding: BotStore.StoredBotSessionBinding;

    const existingShell = Option.isSome(bindingOpt)
      ? yield* threads
          .getThreadShell(bindingOpt.value.threadId)
          .pipe(Effect.orElseSucceed(() => null))
      : null;

    const freshKey = `${exec.channel.id}::${exec.conversationKey}`;
    const wantsFreshThread =
      freshThreadConversationKeys.delete(freshKey) || exec.forceFreshThread === true;
    const reusableMainShell =
      existingShell === null &&
      !wantsFreshThread &&
      exec.target.chatKind === "direct" &&
      exec.senderTrust === "owner" &&
      projectId === ensuredWs.projectId
        ? yield* findMainWorkspaceThread(ensuredWs.projectId, exec.profile.id)
        : null;

    const targetShell =
      existingShell !== null && existingShell.deletedAt === null
        ? existingShell
        : reusableMainShell;

    if (targetShell !== null) {
      const sendMode =
        exec.channel.config.kind === "feishu" || exec.channel.config.kind === "telegram"
          ? exec.channel.config.busyMessageMode
          : "queue";
      const sent = yield* withModeLimit(
        threads.sendToThread({
          projectId: targetShell.projectId,
          commandId,
          threadId: targetShell.id,
          messageId,
          text: fullPrompt,
          attachments: persistedAttachments,
          modelSelection,
          mode: sendMode,
          createdBy: "user",
          creationSource: "server",
        }),
      ).pipe(Effect.result);
      if (Result.isFailure(sent)) {
        yield* store
          .updateDelivery({
            id: exec.deliveryId,
            replyMessageId: handle?.messageId ?? null,
            cardStatus: "failed",
            outcome: "error",
            errorCode: "dispatch_failed",
          })
          .pipe(Effect.ignore);
        yield* exec.adapter
          .finishTurn(exec.target, handle, {
            status: "failed",
            text: "",
            threadId: targetShell.id,
            errorDetail: "无法派发消息到当前会话，请使用 /new 开启新会话重试。",
          })
          .pipe(Effect.ignore);
        return;
      }
      threadId = targetShell.id;
      runId = sent.success.run.id;
      if (Option.isSome(bindingOpt) && existingShell !== null && existingShell.deletedAt === null) {
        binding = {
          ...bindingOpt.value,
          replyContext: exec.target.replyContext,
          turnCount: bindingOpt.value.turnCount + 1,
          lastActiveAt: nowIso,
        };
        yield* store.upsertBinding(binding).pipe(Effect.ignore);
      } else {
        if (Option.isSome(bindingOpt)) {
          yield* store.archiveBinding(bindingOpt.value.id).pipe(Effect.ignore);
        }
        const mirrorDefault =
          exec.channel.config.kind === "feishu" || exec.channel.config.kind === "telegram"
            ? exec.channel.config.mirrorClientTurns
            : false;
        binding = {
          id: BotBindingId.make(`bind:${yield* randomUuidV4}`),
          botId: exec.profile.id,
          channelId: exec.channel.id,
          conversationKey: exec.conversationKey,
          threadId,
          chatKind: exec.target.chatKind,
          displayLabel: `${exec.channel.name} · ${exec.senderDisplay}`,
          overrideProjectId: null,
          overrideEnvironmentId: null,
          overrideModelSelection: null,
          overrideRuntimeMode: null,
          replyContext: exec.target.replyContext,
          mirrorClientTurns: mirrorDefault,
          turnCount: 1,
          lastActiveAt: nowIso,
          archivedAt: null,
        };
        yield* store.upsertBinding(binding).pipe(Effect.ignore);
        yield* onSnapshotChanged().pipe(Effect.ignore);
      }
    } else {
      if (Option.isSome(bindingOpt)) {
        yield* store.archiveBinding(bindingOpt.value.id).pipe(Effect.ignore);
      }
      const toolOverrides = yield* resolveBotToolOverrides(exec.profile, projectId);
      const launched = yield* withModeLimit(
        launches.launch({
          commandId,
          projectId,
          title: `${exec.profile.name} · ${exec.senderDisplay}`.slice(0, 80),
          titleRenamed: false,
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          ...(toolOverrides === undefined ? {} : { toolOverrides }),
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId,
            text: fullPrompt,
            attachments: persistedAttachments,
          },
          createdBy: "user",
          creationSource: "server",
        }),
      ).pipe(Effect.result);

      if (Result.isFailure(launched)) {
        yield* store
          .updateDelivery({
            id: exec.deliveryId,
            replyMessageId: handle?.messageId ?? null,
            cardStatus: "failed",
            outcome: "error",
            errorCode: "launch_failed",
          })
          .pipe(Effect.ignore);
        yield* exec.adapter
          .finishTurn(exec.target, handle, {
            status: "failed",
            text: "",
            threadId: ThreadId.make("unknown"),
            errorDetail: "创建 Bot 会话失败，请检查默认模型和项目配置。",
          })
          .pipe(Effect.ignore);
        return;
      }

      threadId = launched.success.threadId;
      const run = launched.success.projection.runs.find((r) => r.userMessageId === messageId);
      if (!run) {
        yield* store
          .updateDelivery({
            id: exec.deliveryId,
            threadId,
            replyMessageId: handle?.messageId ?? null,
            cardStatus: "failed",
            outcome: "error",
            errorCode: "run_missing",
          })
          .pipe(Effect.ignore);
        return;
      }
      runId = run.id;
      const mirrorDefault =
        exec.channel.config.kind === "feishu" || exec.channel.config.kind === "telegram"
          ? exec.channel.config.mirrorClientTurns
          : false;
      binding = {
        id: BotBindingId.make(`bind:${yield* randomUuidV4}`),
        botId: exec.profile.id,
        channelId: exec.channel.id,
        conversationKey: exec.conversationKey,
        threadId,
        chatKind: exec.target.chatKind,
        displayLabel: `${exec.channel.name} · ${exec.target.chatKind === "group" ? "群聊" : exec.senderDisplay}`,
        overrideProjectId: null,
        overrideEnvironmentId: null,
        overrideModelSelection: null,
        overrideRuntimeMode: null,
        replyContext: exec.target.replyContext,
        mirrorClientTurns: mirrorDefault,
        turnCount: 1,
        lastActiveAt: nowIso,
        archivedAt: null,
      };
      yield* store.upsertBinding(binding).pipe(Effect.ignore);
      yield* onSnapshotChanged().pipe(Effect.ignore);
    }

    yield* store
      .updateDelivery({
        id: exec.deliveryId,
        threadId,
        runId,
        replyMessageId: handle?.messageId ?? null,
        cardStatus: "streaming",
      })
      .pipe(Effect.ignore);

    const tracker: ActiveTurnTracker = {
      deliveryId: exec.deliveryId,
      channelId: exec.channel.id,
      botId: exec.profile.id,
      bindingId: binding.id,
      threadId,
      runId,
      target: exec.target,
      handle,
      startedAtMs,
      modelLabel: modelSelection.model,
      previewText: "",
      recentTools: [],
      lastFlushAtMs: startedAtMs,
      lastFlushSignature: "",
    };
    activeTurnsByRun.set(runId, tracker);
    activeRunsByThread.set(threadId, runId);
  });

  /** Non-blocking cross-project work thread launcher with logical family-tree registration. */
  const dispatchWorkThread = Effect.fn("BotExecutionBridge.dispatchWorkThread")(function* (input: {
    readonly profile: BotProfile;
    readonly channelId: BotChannelId;
    readonly bindingId: BotBindingId;
    readonly rootThreadId: ThreadId;
    readonly targetProjectId: ProjectId;
    readonly targetEnvironmentId?: EnvironmentId | null;
    readonly runtimeMode: RuntimeMode;
    readonly title: string;
    readonly prompt: string;
    readonly useWorktree?: boolean;
  }) {
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const toolOverrides = yield* resolveBotToolOverrides(input.profile, input.targetProjectId);
    const commandId = CommandId.make(`bot-work:${yield* randomUuidV4}`);
    const messageId = MessageId.make(`bot-work-msg:${yield* randomUuidV4}`);

    const launched = yield* launches.launch({
      commandId,
      projectId: input.targetProjectId,
      title: input.title,
      titleRenamed: true,
      modelSelection: input.profile.defaultModelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: "default",
      ...(toolOverrides === undefined ? {} : { toolOverrides }),
      workspaceStrategy:
        input.useWorktree === true ? { type: "worktree", baseRef: "HEAD" } : { type: "root" },
      initialMessage: {
        messageId,
        senderThreadId: input.rootThreadId,
        text: input.prompt,
        attachments: [],
      },
      createdBy: "system",
      creationSource: "server",
    });

    const childThreadId = launched.threadId;
    yield* store.upsertDispatchedThread({
      childThreadId,
      botId: input.profile.id,
      channelId: input.channelId,
      bindingId: input.bindingId,
      rootThreadId: input.rootThreadId,
      targetProjectId: input.targetProjectId,
      targetEnvironmentId: input.targetEnvironmentId ?? null,
      targetEnvironmentLabel: null,
      title: launched.projection.thread.title ?? null,
      worktreePath: launched.projection.thread.worktreePath ?? null,
      kind: "coding",
      targetBotId: null,
      hopDepth: 0,
      status: "running",
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return { threadId: childThreadId };
  });

  const resolveTargetProfile = Effect.fn("BotExecutionBridge.resolveTargetProfile")(function* (
    allProfiles: ReadonlyArray<BotProfile>,
    queryRaw: string,
    excludeBotId?: BotId | null,
  ): Effect.fn.Return<BotProfile, BotError> {
    const query = queryRaw.trim();
    const exactIdMatch = allProfiles.find((p) => p.id === query);
    let targetProfile: BotProfile | undefined = exactIdMatch;
    if (!targetProfile) {
      const lower = query.toLowerCase();
      const nameMatches = allProfiles.filter((p) => p.name.trim().toLowerCase() === lower);
      if (nameMatches.length === 1) {
        targetProfile = nameMatches[0];
      } else if (nameMatches.length > 1) {
        return yield* new BotError({
          code: "conflict",
          message: `Multiple bots match "${query}". Pass an exact botId: ${nameMatches.map((b) => `${b.name} (${b.id})`).join(", ")}.`,
        });
      }
    }
    if (!targetProfile) {
      const available = allProfiles
        .filter((p) => p.enabled && p.id !== excludeBotId)
        .map((p) => `${p.name} (${p.id})`);
      return yield* new BotError({
        code: "not_found",
        message:
          available.length > 0
            ? `Bot "${query}" not found. Available bots: ${available.join(", ")}.`
            : `Bot "${query}" not found and no other enabled bots exist.`,
      });
    }
    if (!targetProfile.enabled) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `Bot "${targetProfile.name}" is disabled.`,
      });
    }
    return targetProfile;
  });

  const inspectCallerCollaborationContext = Effect.fn(
    "BotExecutionBridge.inspectCallerCollaborationContext",
  )(function* (ctxInput: {
    readonly callerThreadId: ThreadId;
    readonly localEnvironmentId?: EnvironmentId | undefined;
  }) {
    const allProfiles = yield* store.listProfiles().pipe(
      Effect.mapError(
        (cause) =>
          new BotError({
            code: "internal",
            message: `Failed to list bots: ${cause.message}`,
          }),
      ),
    );
    const callerBinding = yield* store
      .getActiveBindingByThread(ctxInput.callerThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const callerShell = yield* threads
      .getThreadShell(ctxInput.callerThreadId)
      .pipe(Effect.orElseSucceed(() => null));

    const callerBot =
      (Option.isSome(callerBinding)
        ? allProfiles.find((p) => p.id === callerBinding.value.botId)
        : undefined) ??
      (callerShell !== null
        ? allProfiles.find((p) => p.workspaceProjectId === callerShell.projectId)
        : undefined) ??
      null;
    const callerName = callerBot?.name ?? callerShell?.title ?? "T3 Code";

    const ancestorBotKeys = new Set<string>();
    if (callerBot !== null) {
      ancestorBotKeys.add(botChainKey(ctxInput.localEnvironmentId, callerBot.id));
    }
    let callerHopDepth = 0;
    const visited = new Set<ThreadId>([ctxInput.callerThreadId]);
    let walkCursor: ThreadId | null = ctxInput.callerThreadId;
    for (let step = 0; step < MAX_LINEAGE_WALK_HOPS && walkCursor !== null; step += 1) {
      const dispatched: Option.Option<BotStore.StoredDispatchedThread> = yield* store
        .getDispatchedThread(walkCursor)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(dispatched)) break;
      const entry: BotStore.StoredDispatchedThread = dispatched.value;
      if (step === 0 && entry.kind === "bot_collaboration") {
        callerHopDepth = Math.max(callerHopDepth, entry.hopDepth);
      }
      if (entry.botId !== null) {
        ancestorBotKeys.add(botChainKey(ctxInput.localEnvironmentId, entry.botId));
      }
      if (entry.targetBotId !== null) {
        ancestorBotKeys.add(
          botChainKey(entry.targetEnvironmentId ?? ctxInput.localEnvironmentId, entry.targetBotId),
        );
      }
      if (visited.has(entry.rootThreadId)) break;
      visited.add(entry.rootThreadId);
      walkCursor = entry.rootThreadId;
    }

    // Propagate guest trust and cross-machine collaboration lineage from incoming envelopes.
    let originTrust: BotSenderTrust =
      Option.isSome(callerBinding) && callerBinding.value.chatKind === "group" ? "guest" : "owner";
    const callerProj = yield* projections
      .getThreadProjection(ctxInput.callerThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (callerProj !== null) {
      for (const msg of callerProj.messages) {
        if (msg.role !== "user" || msg.createdBy === "system") continue;
        const parsed = parseBotCollaborationHeader(msg.text);
        if (parsed !== null) {
          callerHopDepth = Math.max(callerHopDepth, parsed.hopDepth);
          for (const entry of parsed.chain) {
            ancestorBotKeys.add(entry);
          }
          if (parsed.trust === "guest") {
            originTrust = "guest";
          }
        } else if (originTrust === "owner" && /\btrust:\s*guest\b/i.test(msg.text)) {
          originTrust = "guest";
        }
      }
    }

    return {
      allProfiles,
      callerBinding,
      callerShell,
      callerBot,
      callerName,
      callerHopDepth,
      ancestorBotKeys: [...ancestorBotKeys],
      originTrust,
    };
  });

  const wouldWakeCreateCycle = Effect.fnUntraced(function* (params: {
    readonly sourceThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
    readonly entryRootThreadId: ThreadId;
    readonly wakeSenderThreadId: ThreadId | undefined;
    readonly triggeredByWake: boolean;
  }): Effect.fn.Return<boolean> {
    if (params.targetThreadId === params.sourceThreadId) return true;
    if (params.triggeredByWake) {
      if (params.wakeSenderThreadId === undefined) return true;
      if (
        params.wakeSenderThreadId === params.targetThreadId ||
        params.wakeSenderThreadId === params.entryRootThreadId ||
        params.wakeSenderThreadId === params.sourceThreadId
      ) {
        return true;
      }
    }

    const forbidden = new Set<ThreadId>([params.sourceThreadId]);
    if (params.wakeSenderThreadId !== undefined) {
      forbidden.add(params.wakeSenderThreadId);
    }
    const startNodes =
      params.targetThreadId === params.entryRootThreadId
        ? [params.targetThreadId]
        : [params.targetThreadId, params.entryRootThreadId];

    for (const start of startNodes) {
      const visited = new Set<ThreadId>([start]);
      let cursor: ThreadId | null = start;
      for (let step = 0; step < MAX_LINEAGE_WALK_HOPS && cursor !== null; step += 1) {
        const rowOpt: Option.Option<BotStore.StoredDispatchedThread> = yield* store
          .getDispatchedThread(cursor)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(rowOpt)) break;
        const parentId: ThreadId = rowOpt.value.rootThreadId;
        if (forbidden.has(parentId) || visited.has(parentId)) {
          return true;
        }
        visited.add(parentId);
        cursor = parentId;
      }
    }
    return false;
  });

  const readRemoteCollaborationReply = Effect.fn("BotExecutionBridge.readRemoteCollaborationReply")(
    function* (
      followScope: McpInvocationContext.McpInvocationScope,
      targetEnvironmentId: EnvironmentId,
      childThreadId: ThreadId,
      runId: RunId | null,
      failed: boolean,
    ) {
      if (peerForwarding === undefined) return "";
      let replyText = "";
      let errorText = "";
      let afterPosition = 0;
      for (let page = 0; page < 10; page += 1) {
        const readRes = yield* peerForwarding
          .readThread(followScope, targetEnvironmentId, {
            threadId: childThreadId,
            view: failed ? "activity" : "messages",
            limit: 100,
            runLimit: 50,
            maxCharsPerItem: 20_000,
            afterPosition,
          })
          .pipe(Effect.result);
        if (Result.isFailure(readRes)) break;
        const read = readRes.success;
        for (const item of read.items) {
          if (runId !== null && item.runId !== runId) continue;
          if (item.type === "assistant_message" && item.text) {
            replyText = item.text;
          } else if (failed && item.type === "error" && item.text) {
            errorText = item.text;
          }
        }
        if (!read.hasMore || read.nextPosition === null) break;
        afterPosition = read.nextPosition;
      }
      return (failed && errorText.length > 0 ? errorText : replyText).trim().slice(0, 2_000);
    },
  );

  const settleRemoteDispatchedThread = Effect.fn("BotExecutionBridge.settleRemoteDispatchedThread")(
    function* (
      entry: BotStore.StoredDispatchedThread,
      nextStatus: "completed" | "failed" | "cancelled",
      summaryText: string,
    ) {
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const liveBinding = yield* resolveLiveBindingForDispatched(entry);
      const targetThreadId = Option.isSome(liveBinding)
        ? liveBinding.value.threadId
        : entry.rootThreadId;
      const rotatedToNewSession = targetThreadId !== entry.rootThreadId;
      const blockedByCycle = yield* wouldWakeCreateCycle({
        sourceThreadId: entry.childThreadId,
        targetThreadId,
        entryRootThreadId: entry.rootThreadId,
        wakeSenderThreadId: undefined,
        triggeredByWake: false,
      });

      const isCollab = entry.kind === "bot_collaboration";
      const envSuffix = entry.targetEnvironmentLabel ? ` (${entry.targetEnvironmentLabel})` : "";
      const collabSourceLabel = `${entry.targetBotName?.trim() || entry.title?.split("→")[1]?.split(":")[0]?.trim() || entry.targetBotId || "Remote Bot"}${envSuffix}`;
      const codingTaskLabel = entry.title?.trim() || entry.targetProjectId;
      const codingSourceLabel = `${codingTaskLabel}${envSuffix}`;

      // Queue the wake on the caller thread BEFORE marking this remote task/collaboration terminal
      // so any upstream waitForThread never observes a gap before the caller's summary run is queued.
      if (!blockedByCycle && targetThreadId !== entry.childThreadId) {
        const primaryShell = yield* threads
          .getThreadShell(targetThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        const wakeShell =
          primaryShell !== null && primaryShell.deletedAt === null
            ? primaryShell
            : rotatedToNewSession
              ? yield* threads
                  .getThreadShell(entry.rootThreadId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
        if (wakeShell !== null && wakeShell.deletedAt === null) {
          const isRotatedWake = wakeShell.id !== entry.rootThreadId;
          const header = isCollab
            ? isRotatedWake
              ? `[Bot collaboration from earlier session ${nextStatus}] (From ${collabSourceLabel}): briefly report the outcome to the user without derailing the current topic.`
              : `[Bot collaboration ${nextStatus}] (From ${collabSourceLabel}):`
            : isRotatedWake
              ? `[Background task from earlier session ${nextStatus}] (${codingSourceLabel}): briefly report the outcome to the user without derailing the current topic.`
              : `Dispatched task ${nextStatus} (${codingSourceLabel}):`;
          yield* threads
            .sendToThread({
              projectId: wakeShell.projectId,
              commandId: CommandId.make(`bot-wake:${yield* randomUuidV4}`),
              threadId: wakeShell.id,
              messageId: MessageId.make(`bot-wake-msg:${yield* randomUuidV4}`),
              senderThreadId: entry.childThreadId,
              text: `${header}\n\n${summaryText || "(no text output)"}`,
              attachments: [],
              mode: "queue",
              createdBy: "agent",
              creationSource: "server",
            })
            .pipe(Effect.ignore);
        }
      }

      yield* store
        .upsertDispatchedThread({
          ...entry,
          status: nextStatus,
          awaitingInput: false,
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      yield* onSnapshotChanged().pipe(Effect.ignore);
      yield* maybeSettleDeferredParent(entry.rootThreadId).pipe(Effect.ignore);

      if (entry.botId !== null) {
        const memorySource = isCollab
          ? `Bot collaboration${envSuffix}`
          : (entry.targetEnvironmentLabel ?? entry.targetProjectId);
        yield* workspace
          .recordDispatchedTaskMemory({
            botId: entry.botId,
            projectName: memorySource,
            title: entry.title ?? (isCollab ? collabSourceLabel : codingTaskLabel),
            status: nextStatus,
            summary: summaryText,
            dateIso: nowIso,
          })
          .pipe(Effect.ignore);
      }
    },
  );

  const followRemoteDispatchedThread = Effect.fn("BotExecutionBridge.followRemoteDispatchedThread")(
    function* (childThreadId: ThreadId, options?: { readonly replaceExisting?: boolean }) {
      if (peerForwarding === undefined) return;
      const existing = remoteCollabFollowers.get(childThreadId);
      if (existing !== undefined) {
        if (options?.replaceExisting !== true) return;
        remoteCollabFollowers.delete(childThreadId);
        yield* Fiber.interrupt(existing.fiber).pipe(Effect.ignore);
      }

      const token = Symbol("remote-dispatched-follower");
      const loop = Effect.gen(function* () {
        let transientFailures = 0;
        while (true) {
          const entryOpt = yield* store
            .getDispatchedThread(childThreadId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(entryOpt)) return;
          const entry = entryOpt.value;
          if (entry.status !== "running" || entry.targetEnvironmentId === null) {
            return;
          }

          const rootShell = yield* threads
            .getThreadShell(entry.rootThreadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (rootShell === null || rootShell.deletedAt !== null) {
            const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
            yield* store
              .upsertDispatchedThread({
                ...entry,
                status: "cancelled",
                awaitingInput: false,
                updatedAt: nowIso,
              })
              .pipe(Effect.ignore);
            yield* onSnapshotChanged().pipe(Effect.ignore);
            return;
          }

          const namespacePrefix =
            entry.kind === "bot_collaboration" ? "bot-collab" : "bot-dispatch";
          const followScope: McpInvocationContext.McpInvocationScope = {
            environmentId:
              entry.callerEnvironmentId ??
              localEnvironmentId ??
              EnvironmentId.make("environment:local"),
            requestNamespace: `${namespacePrefix}:${entry.rootThreadId}`,
            thread: {
              threadId: entry.rootThreadId,
              providerSessionId: `${namespacePrefix}:${entry.childThreadId}`,
              providerInstanceId: rootShell.providerInstanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 0,
          };

          const waitedRes = yield* peerForwarding
            .waitForThread(followScope, entry.targetEnvironmentId, {
              threadId: entry.childThreadId,
              ...(entry.remoteRunId !== null ? { runId: entry.remoteRunId } : {}),
              timeoutMs: REMOTE_COLLAB_WAIT_MS,
              untilDelegatedWorkSettled: true,
            })
            .pipe(Effect.result);

          if (Result.isFailure(waitedRes)) {
            const error = waitedRes.failure;
            let permanent = isPermanentRemoteCollabFailure(error);
            if (!permanent && error.code === "invalid_request" && peerLinks !== undefined) {
              const linkOpt = yield* peerLinks
                .get(entry.targetEnvironmentId)
                .pipe(Effect.orElseSucceed(() => Option.none()));
              if (Option.isNone(linkOpt)) permanent = true;
            }
            if (permanent) {
              yield* settleRemoteDispatchedThread(entry, "failed", error.message);
              return;
            }
            transientFailures += 1;
            if (transientFailures > REMOTE_COLLAB_MAX_TRANSIENT_RETRIES) {
              const kindLabel =
                entry.kind === "bot_collaboration" ? "collaboration" : "dispatched task";
              yield* settleRemoteDispatchedThread(
                entry,
                "failed",
                `Unable to reach linked environment ${entry.targetEnvironmentLabel ?? entry.targetEnvironmentId} for ${kindLabel} ${entry.childThreadId}: ${error.message}`,
              );
              return;
            }
            const delayMs = Math.min(30_000, 1_000 * 2 ** (transientFailures - 1));
            yield* Effect.sleep(Duration.millis(delayMs));
            continue;
          }

          transientFailures = 0;
          const waited = waitedRes.success;
          if (waited.timedOut) {
            const nextAwaiting = waited.status === "waiting";
            if (nextAwaiting !== entry.awaitingInput) {
              const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
              yield* store
                .upsertDispatchedThread({
                  ...entry,
                  awaitingInput: nextAwaiting,
                  updatedAt: nowIso,
                })
                .pipe(Effect.ignore);
              yield* onSnapshotChanged().pipe(Effect.ignore);
            }
            continue;
          }

          const finalRunId = waited.resultRun?.runId ?? waited.runId;
          const finalStatus = waited.resultRun?.status ?? waited.status;
          if (
            finalStatus !== "completed" &&
            finalStatus !== "failed" &&
            finalStatus !== "cancelled" &&
            finalStatus !== "interrupted" &&
            finalStatus !== "rolled_back"
          ) {
            const nextAwaiting = finalStatus === "waiting";
            if (nextAwaiting !== entry.awaitingInput) {
              const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
              yield* store
                .upsertDispatchedThread({
                  ...entry,
                  awaitingInput: nextAwaiting,
                  updatedAt: nowIso,
                })
                .pipe(Effect.ignore);
              yield* onSnapshotChanged().pipe(Effect.ignore);
            }
            continue;
          }

          const nextStatus: "completed" | "failed" | "cancelled" =
            finalStatus === "completed"
              ? "completed"
              : finalStatus === "failed"
                ? "failed"
                : "cancelled";
          const summaryText = yield* readRemoteCollaborationReply(
            followScope,
            entry.targetEnvironmentId,
            entry.childThreadId,
            finalRunId,
            nextStatus === "failed",
          );
          yield* settleRemoteDispatchedThread(entry, nextStatus, summaryText);
          return;
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (remoteCollabFollowers.get(childThreadId)?.token === token) {
              remoteCollabFollowers.delete(childThreadId);
            }
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Remote bot dispatched follower exited unexpectedly", {
            childThreadId,
            cause,
          }),
        ),
      );

      const fiber = yield* Effect.forkIn(scope)(loop);
      remoteCollabFollowers.set(childThreadId, { token, fiber });
    },
  );

  const followRemoteBotCollaboration = followRemoteDispatchedThread;

  const recordRemoteDispatchedTask = Effect.fn("BotExecutionBridge.recordRemoteDispatchedTask")(
    function* (recordInput: {
      readonly childThreadId: ThreadId;
      readonly callerThreadId: ThreadId;
      readonly targetProjectId: ProjectId;
      readonly targetEnvironmentId: EnvironmentId;
      readonly targetEnvironmentLabel?: string | null;
      readonly title?: string | null;
      readonly remoteRunId?: RunId | null;
    }): Effect.fn.Return<boolean> {
      if (recordInput.childThreadId === recordInput.callerThreadId) return false;
      const parentBinding = yield* store
        .getActiveBindingByThread(recordInput.callerThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      let botId: BotId | null = Option.isSome(parentBinding) ? parentBinding.value.botId : null;
      if (botId === null) {
        const parentShell = yield* threads
          .getThreadShell(recordInput.callerThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (parentShell !== null) {
          const allProfiles = yield* store
            .listProfiles()
            .pipe(Effect.orElseSucceed(() => [] as const));
          botId =
            allProfiles.find((p) => p.workspaceProjectId === parentShell.projectId)?.id ?? null;
        }
      }
      if (botId === null) return false;

      const resolvedEnvLabel =
        recordInput.targetEnvironmentLabel?.trim() ||
        (peerLinks !== undefined
          ? yield* peerLinks.get(recordInput.targetEnvironmentId).pipe(
              Effect.map((opt) =>
                Option.isSome(opt) ? opt.value.label : String(recordInput.targetEnvironmentId),
              ),
              Effect.orElseSucceed(() => String(recordInput.targetEnvironmentId)),
            )
          : String(recordInput.targetEnvironmentId));

      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const existingOpt = yield* store
        .getDispatchedThread(recordInput.childThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      yield* store
        .upsertDispatchedThread({
          childThreadId: recordInput.childThreadId,
          botId: Option.isSome(existingOpt) ? existingOpt.value.botId : botId,
          channelId: Option.isSome(existingOpt)
            ? existingOpt.value.channelId
            : Option.isSome(parentBinding)
              ? parentBinding.value.channelId
              : null,
          bindingId: Option.isSome(existingOpt)
            ? existingOpt.value.bindingId
            : Option.isSome(parentBinding)
              ? parentBinding.value.id
              : null,
          rootThreadId: Option.isSome(existingOpt)
            ? existingOpt.value.rootThreadId
            : recordInput.callerThreadId,
          targetProjectId: recordInput.targetProjectId,
          targetEnvironmentId: recordInput.targetEnvironmentId,
          targetEnvironmentLabel: resolvedEnvLabel,
          title: recordInput.title ?? (Option.isSome(existingOpt) ? existingOpt.value.title : null),
          worktreePath: null,
          kind: "coding",
          targetBotId: null,
          targetBotName: null,
          callerEnvironmentId:
            localEnvironmentId ??
            (Option.isSome(existingOpt) ? existingOpt.value.callerEnvironmentId : null),
          callerEnvironmentLabel:
            localEnvironmentLabel ??
            (Option.isSome(existingOpt) ? existingOpt.value.callerEnvironmentLabel : null),
          awaitingInput: false,
          remoteRunId: recordInput.remoteRunId ?? null,
          hopDepth: 0,
          status: "running",
          createdAt: Option.isSome(existingOpt) ? existingOpt.value.createdAt : nowIso,
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      yield* onSnapshotChanged().pipe(Effect.ignore);
      yield* followRemoteDispatchedThread(recordInput.childThreadId, { replaceExisting: true });
      return true;
    },
  );

  const resumeRemoteDispatchedTask = Effect.fn("BotExecutionBridge.resumeRemoteDispatchedTask")(
    function* (resumeInput: {
      readonly childThreadId: ThreadId;
      readonly targetEnvironmentId: EnvironmentId;
      readonly remoteRunId?: RunId | null;
    }): Effect.fn.Return<boolean> {
      const existingOpt = yield* store
        .getDispatchedThread(resumeInput.childThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(existingOpt)) return false;
      const entry = existingOpt.value;
      if (entry.targetEnvironmentId !== resumeInput.targetEnvironmentId) return false;

      // Never interfere with RemoteDelegation-managed subagent rows, which have their own follower.
      if (entry.kind === "coding") {
        const rootProj = yield* projections
          .getThreadProjection(entry.rootThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        const managedByRemoteDelegation =
          rootProj?.subagents.some(
            (subagent) =>
              subagent.remoteChild?.environmentId === resumeInput.targetEnvironmentId &&
              subagent.remoteChild.threadId === entry.childThreadId,
          ) ?? false;
        if (managedByRemoteDelegation) return false;
      }

      const nextRunId = resumeInput.remoteRunId ?? entry.remoteRunId;
      const needsRestart =
        entry.status !== "running" ||
        (resumeInput.remoteRunId !== undefined &&
          resumeInput.remoteRunId !== null &&
          resumeInput.remoteRunId !== entry.remoteRunId) ||
        !remoteCollabFollowers.has(entry.childThreadId);
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      yield* store
        .upsertDispatchedThread({
          ...entry,
          status: "running",
          awaitingInput: false,
          remoteRunId: nextRunId,
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      yield* onSnapshotChanged().pipe(Effect.ignore);
      if (needsRestart) {
        yield* followRemoteDispatchedThread(entry.childThreadId, { replaceExisting: true });
      }
      return true;
    },
  );

  const recordRemoteBotCollaboration = Effect.fn("BotExecutionBridge.recordRemoteBotCollaboration")(
    function* (recordInput: {
      readonly childThreadId: ThreadId;
      readonly callerThreadId: ThreadId;
      readonly callerBotId: BotId | null;
      readonly callerName?: string | null;
      readonly callerEnvironmentId?: EnvironmentId | null;
      readonly callerEnvironmentLabel?: string | null;
      readonly callerChannelId: BotChannelId | null;
      readonly callerBindingId: BotBindingId | null;
      readonly targetBotId: BotId;
      readonly targetBotName?: string | null;
      readonly targetProjectId: ProjectId;
      readonly targetEnvironmentId: EnvironmentId;
      readonly targetEnvironmentLabel: string;
      readonly title: string;
      readonly collaborationKind?: BotCollaborationKind | null;
      readonly remoteRunId?: RunId | null;
      readonly hopDepth: number;
    }) {
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const existingOpt = yield* store
        .getDispatchedThread(recordInput.childThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      yield* store
        .upsertDispatchedThread({
          childThreadId: recordInput.childThreadId,
          botId: Option.isSome(existingOpt) ? existingOpt.value.botId : recordInput.callerBotId,
          channelId: Option.isSome(existingOpt)
            ? existingOpt.value.channelId
            : recordInput.callerChannelId,
          bindingId: Option.isSome(existingOpt)
            ? existingOpt.value.bindingId
            : recordInput.callerBindingId,
          rootThreadId: Option.isSome(existingOpt)
            ? existingOpt.value.rootThreadId
            : recordInput.callerThreadId,
          targetProjectId: recordInput.targetProjectId,
          targetEnvironmentId: recordInput.targetEnvironmentId,
          targetEnvironmentLabel: recordInput.targetEnvironmentLabel,
          title: recordInput.title,
          worktreePath: null,
          kind: "bot_collaboration",
          targetBotId: recordInput.targetBotId,
          targetBotName:
            recordInput.targetBotName ??
            (Option.isSome(existingOpt) ? existingOpt.value.targetBotName : null),
          callerName:
            recordInput.callerName ??
            (Option.isSome(existingOpt) ? existingOpt.value.callerName : null),
          callerBotId:
            recordInput.callerBotId ??
            (Option.isSome(existingOpt) ? existingOpt.value.callerBotId : null),
          callerEnvironmentId:
            recordInput.callerEnvironmentId ??
            localEnvironmentId ??
            (Option.isSome(existingOpt) ? existingOpt.value.callerEnvironmentId : null),
          callerEnvironmentLabel:
            recordInput.callerEnvironmentLabel ??
            localEnvironmentLabel ??
            (Option.isSome(existingOpt) ? existingOpt.value.callerEnvironmentLabel : null),
          collaborationKind:
            recordInput.collaborationKind ??
            (Option.isSome(existingOpt) ? existingOpt.value.collaborationKind : null),
          awaitingInput: false,
          remoteRunId: recordInput.remoteRunId ?? null,
          hopDepth: recordInput.hopDepth,
          status: "running",
          createdAt: Option.isSome(existingOpt) ? existingOpt.value.createdAt : nowIso,
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      yield* onSnapshotChanged().pipe(Effect.ignore);
      yield* followRemoteDispatchedThread(recordInput.childThreadId, { replaceExisting: true });
    },
  );

  const askBot = Effect.fn("BotExecutionBridge.askBot")(function* (askInput: {
    readonly callerThreadId: ThreadId;
    readonly callerRuntimeMode: RuntimeMode;
    readonly localEnvironmentId?: EnvironmentId | undefined;
    readonly targetBot: string;
    readonly kind: BotCollaborationKind;
    readonly message: string;
    readonly title?: string | undefined;
    readonly followUpThreadId?: ThreadId | undefined;
    readonly linkForThread: (threadId: ThreadId, title?: string) => string;
  }): Effect.fn.Return<BotMcpAskResult, BotError> {
    const ctx = yield* inspectCallerCollaborationContext({
      callerThreadId: askInput.callerThreadId,
      localEnvironmentId: askInput.localEnvironmentId,
    });
    const { allProfiles, callerBinding, callerBot, callerName, callerHopDepth, originTrust } = ctx;
    const targetProfile = yield* resolveTargetProfile(
      allProfiles,
      askInput.targetBot,
      callerBot?.id,
    );
    if (callerBot !== null && targetProfile.id === callerBot.id) {
      return yield* new BotError({
        code: "validation",
        message: `Bot "${callerBot.name}" cannot call t3_bot_ask on itself.`,
      });
    }

    const nextHopDepth = callerHopDepth + 1;
    if (nextHopDepth > MAX_BOT_COLLABORATION_HOPS) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `Bot collaboration hop limit (${MAX_BOT_COLLABORATION_HOPS}) reached. Report back to your caller instead of delegating further.`,
      });
    }
    const ancestorSet = new Set(ctx.ancestorBotKeys);
    const targetKey = botChainKey(askInput.localEnvironmentId, targetProfile.id);
    if (ancestorSet.has(targetKey) || ancestorSet.has(String(targetProfile.id))) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `Collaboration cycle detected: "${targetProfile.name}" is already in this call chain. Reply directly to your caller instead.`,
      });
    }

    const runningForTarget = yield* store
      .countRunningForTargetBot(targetProfile.id)
      .pipe(Effect.orElseSucceed(() => 0));
    if (runningForTarget >= targetProfile.quotaPolicy.maxConcurrentRuns) {
      return yield* new BotError({
        code: "conflict",
        message: `Bot "${targetProfile.name}" is at its concurrent run limit (${targetProfile.quotaPolicy.maxConcurrentRuns}). Try again once an active run finishes.`,
      });
    }

    const effectiveMode = narrowRuntimeMode(
      askInput.callerRuntimeMode,
      targetProfile.maxRuntimeMode,
      managedPolicy.document?.limits?.maxRuntimeMode,
    );

    const targetWs = yield* workspace
      .ensureWorkspace({
        botId: targetProfile.id,
        name: targetProfile.name,
        existingProjectId: targetProfile.workspaceProjectId,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new BotError({
              code: "internal",
              message: `Failed to ensure workspace for bot "${targetProfile.name}": ${cause.message}`,
            }),
        ),
      );

    const envelope = formatBotCollaborationEnvelope({
      fromName: callerName,
      kind: askInput.kind,
      trust: originTrust,
      hopDepth: nextHopDepth,
      maxHops: MAX_BOT_COLLABORATION_HOPS,
      chain: ctx.ancestorBotKeys,
      body: askInput.message,
    });
    const fullPrompt =
      targetProfile.systemPromptPrefix && targetProfile.systemPromptPrefix.trim().length > 0
        ? `[bot_instructions]\n${targetProfile.systemPromptPrefix.trim()}\n[/bot_instructions]\n\n${envelope}`
        : envelope;

    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const compactTitle = (
      askInput.title?.trim() ||
      `${callerName} → ${targetProfile.name}: ${askInput.message.replace(/\s+/g, " ").trim()}`
    ).slice(0, 80);

    const withModeLimit = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
      Effect.provideService(eff, DispatchModeLimit, {
        runtimeMode: effectiveMode,
        interactionMode: "default",
      });

    if (askInput.followUpThreadId !== undefined) {
      const followUpShell = yield* threads
        .getThreadShell(askInput.followUpThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        followUpShell === null ||
        followUpShell.deletedAt !== null ||
        followUpShell.projectId !== targetWs.projectId
      ) {
        return yield* new BotError({
          code: "not_found",
          message: `Follow-up collaboration thread "${askInput.followUpThreadId}" was not found for bot "${targetProfile.name}".`,
        });
      }
      const existingEntry = yield* store
        .getDispatchedThread(askInput.followUpThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (
        Option.isSome(existingEntry) &&
        existingEntry.value.kind === "bot_collaboration" &&
        existingEntry.value.rootThreadId !== askInput.callerThreadId &&
        (callerBot === null || existingEntry.value.botId !== callerBot.id)
      ) {
        return yield* new BotError({
          code: "blocked_by_policy",
          message: `Cannot send follow-up to collaboration thread owned by another caller.`,
        });
      }
      if (Option.isSome(existingEntry)) {
        yield* store
          .upsertDispatchedThread({
            ...existingEntry.value,
            targetBotName: targetProfile.name,
            callerName,
            callerBotId: callerBot?.id ?? existingEntry.value.callerBotId,
            callerEnvironmentId:
              askInput.localEnvironmentId ??
              localEnvironmentId ??
              existingEntry.value.callerEnvironmentId,
            callerEnvironmentLabel:
              localEnvironmentLabel ?? existingEntry.value.callerEnvironmentLabel,
            collaborationKind: askInput.kind,
            awaitingInput: false,
            status: "running",
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
      } else {
        yield* store
          .upsertDispatchedThread({
            childThreadId: askInput.followUpThreadId,
            botId: callerBot?.id ?? null,
            channelId: Option.isSome(callerBinding) ? callerBinding.value.channelId : null,
            bindingId: Option.isSome(callerBinding) ? callerBinding.value.id : null,
            rootThreadId: askInput.callerThreadId,
            targetProjectId: targetWs.projectId,
            targetEnvironmentId: null,
            targetEnvironmentLabel: null,
            title: followUpShell.title ?? null,
            worktreePath: null,
            kind: "bot_collaboration",
            targetBotId: targetProfile.id,
            targetBotName: targetProfile.name,
            callerName,
            callerBotId: callerBot?.id ?? null,
            callerEnvironmentId: askInput.localEnvironmentId ?? localEnvironmentId ?? null,
            callerEnvironmentLabel: localEnvironmentLabel ?? null,
            collaborationKind: askInput.kind,
            awaitingInput: false,
            hopDepth: nextHopDepth,
            status: "running",
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
      }
      const sent = yield* withModeLimit(
        threads.sendToThread({
          projectId: followUpShell.projectId,
          commandId: CommandId.make(`bot-collab-send:${yield* randomUuidV4}`),
          threadId: followUpShell.id,
          messageId: MessageId.make(`bot-collab-msg:${yield* randomUuidV4}`),
          senderThreadId: askInput.callerThreadId,
          text: fullPrompt,
          attachments: [],
          modelSelection: targetProfile.defaultModelSelection,
          mode: "queue",
          createdBy: "agent",
          creationSource: "mcp",
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new BotError({
              code: "internal",
              message: `Failed to continue collaboration with "${targetProfile.name}": ${String(cause)}`,
            }),
        ),
      );
      yield* onSnapshotChanged().pipe(Effect.ignore);
      return {
        targetBotId: targetProfile.id,
        targetBotName: targetProfile.name,
        ...(askInput.localEnvironmentId !== undefined
          ? { environmentId: askInput.localEnvironmentId }
          : {}),
        threadId: followUpShell.id,
        runId: sent.run.id,
        link: askInput.linkForThread(followUpShell.id, followUpShell.title),
        kind: askInput.kind,
        hopDepth: nextHopDepth,
        status: "running",
        next: `End your turn; you will be woken automatically when ${targetProfile.name} replies. Do not poll.`,
      };
    }

    const childThreadId = ThreadId.make(`bot-collab:${yield* randomUuidV4}`);
    const toolOverrides = yield* resolveBotToolOverrides(targetProfile, targetWs.projectId);
    const commandId = CommandId.make(`bot-collab:${yield* randomUuidV4}`);
    const messageId = MessageId.make(`bot-collab-msg:${yield* randomUuidV4}`);

    yield* store
      .upsertDispatchedThread({
        childThreadId,
        botId: callerBot?.id ?? null,
        channelId: Option.isSome(callerBinding) ? callerBinding.value.channelId : null,
        bindingId: Option.isSome(callerBinding) ? callerBinding.value.id : null,
        rootThreadId: askInput.callerThreadId,
        targetProjectId: targetWs.projectId,
        targetEnvironmentId: null,
        targetEnvironmentLabel: null,
        title: compactTitle,
        worktreePath: null,
        kind: "bot_collaboration",
        targetBotId: targetProfile.id,
        targetBotName: targetProfile.name,
        callerName,
        callerBotId: callerBot?.id ?? null,
        callerEnvironmentId: askInput.localEnvironmentId ?? localEnvironmentId ?? null,
        callerEnvironmentLabel: localEnvironmentLabel ?? null,
        collaborationKind: askInput.kind,
        awaitingInput: false,
        hopDepth: nextHopDepth,
        status: "running",
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .pipe(Effect.ignore);

    const launched = yield* withModeLimit(
      launches.launch({
        commandId,
        threadId: childThreadId,
        projectId: targetWs.projectId,
        title: compactTitle,
        titleRenamed: true,
        modelSelection: targetProfile.defaultModelSelection,
        runtimeMode: effectiveMode,
        interactionMode: "default",
        ...(toolOverrides === undefined ? {} : { toolOverrides }),
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId,
          senderThreadId: askInput.callerThreadId,
          text: fullPrompt,
          attachments: [],
        },
        createdBy: "agent",
        creationSource: "mcp",
      }),
    ).pipe(Effect.result);

    if (Result.isFailure(launched)) {
      yield* store
        .upsertDispatchedThread({
          childThreadId,
          botId: callerBot?.id ?? null,
          channelId: Option.isSome(callerBinding) ? callerBinding.value.channelId : null,
          bindingId: Option.isSome(callerBinding) ? callerBinding.value.id : null,
          rootThreadId: askInput.callerThreadId,
          targetProjectId: targetWs.projectId,
          targetEnvironmentId: null,
          targetEnvironmentLabel: null,
          title: compactTitle,
          worktreePath: null,
          kind: "bot_collaboration",
          targetBotId: targetProfile.id,
          targetBotName: targetProfile.name,
          hopDepth: nextHopDepth,
          status: "failed",
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      return yield* new BotError({
        code: "internal",
        message: `Failed to launch collaboration with "${targetProfile.name}": ${String(launched.failure)}`,
      });
    }

    const launchedRunId =
      launched.success.projection?.runs?.find((r) => r.userMessageId === messageId)?.id ??
      launched.success.projection?.runs?.at(-1)?.id ??
      null;
    yield* onSnapshotChanged().pipe(Effect.ignore);
    return {
      targetBotId: targetProfile.id,
      targetBotName: targetProfile.name,
      ...(askInput.localEnvironmentId !== undefined
        ? { environmentId: askInput.localEnvironmentId }
        : {}),
      threadId: launched.success.threadId,
      ...(launchedRunId !== null ? { runId: launchedRunId } : {}),
      link: askInput.linkForThread(launched.success.threadId, compactTitle),
      kind: askInput.kind,
      hopDepth: nextHopDepth,
      status: "running",
      next: `End your turn; you will be woken automatically when ${targetProfile.name} replies. Do not poll.`,
    };
  });

  const askBotFromPeer = Effect.fn("BotExecutionBridge.askBotFromPeer")(function* (peerInput: {
    readonly input: BotMcpPeerAskInput;
    readonly callerRuntimeMode: RuntimeMode;
    readonly localEnvironmentId: EnvironmentId;
    readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
    readonly linkForThread: (threadId: ThreadId, title?: string) => string;
  }): Effect.fn.Return<BotMcpPeerAskResult, BotError> {
    const { input: req, callerRuntimeMode, localEnvironmentId, linkOrigin } = peerInput;
    const allProfiles = yield* store.listProfiles().pipe(
      Effect.mapError(
        (cause) =>
          new BotError({
            code: "internal",
            message: `Failed to list bots: ${cause.message}`,
          }),
      ),
    );
    const targetProfile = yield* resolveTargetProfile(allProfiles, req.targetBot);

    const nextHopDepth = req.callerHopDepth + 1;
    if (nextHopDepth > MAX_BOT_COLLABORATION_HOPS) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `Bot collaboration hop limit (${MAX_BOT_COLLABORATION_HOPS}) reached. Report back to your caller instead of delegating further.`,
      });
    }
    const ancestorSet = new Set(req.ancestorBotKeys);
    const targetKey = botChainKey(localEnvironmentId, targetProfile.id);
    if (ancestorSet.has(targetKey)) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `Collaboration cycle detected: "${targetProfile.name}" is already in this call chain. Reply directly to your caller instead.`,
      });
    }

    const runningForTarget = yield* store
      .countRunningForTargetBot(targetProfile.id)
      .pipe(Effect.orElseSucceed(() => 0));
    if (runningForTarget >= targetProfile.quotaPolicy.maxConcurrentRuns) {
      return yield* new BotError({
        code: "conflict",
        message: `Bot "${targetProfile.name}" is at its concurrent run limit (${targetProfile.quotaPolicy.maxConcurrentRuns}). Try again once an active run finishes.`,
      });
    }

    const effectiveMode = narrowRuntimeMode(
      callerRuntimeMode,
      targetProfile.maxRuntimeMode,
      managedPolicy.document?.limits?.maxRuntimeMode,
    );

    const targetWs = yield* workspace
      .ensureWorkspace({
        botId: targetProfile.id,
        name: targetProfile.name,
        existingProjectId: targetProfile.workspaceProjectId,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new BotError({
              code: "internal",
              message: `Failed to ensure workspace for bot "${targetProfile.name}": ${cause.message}`,
            }),
        ),
      );

    const callerLabel = req.callerEnvironmentLabel
      ? `${req.callerName} (${req.callerEnvironmentLabel})`
      : req.callerName;
    const nextChain = [...ancestorSet];
    if (req.callerBotId !== undefined && req.callerBotId !== null) {
      const callerKey = botChainKey(req.callerEnvironmentId, req.callerBotId);
      if (!ancestorSet.has(callerKey)) nextChain.push(callerKey);
    }

    const envelope = formatBotCollaborationEnvelope({
      fromName: callerLabel,
      kind: req.kind,
      trust: req.originTrust,
      hopDepth: nextHopDepth,
      maxHops: MAX_BOT_COLLABORATION_HOPS,
      chain: nextChain,
      body: req.message,
    });
    const fullPrompt =
      targetProfile.systemPromptPrefix && targetProfile.systemPromptPrefix.trim().length > 0
        ? `[bot_instructions]\n${targetProfile.systemPromptPrefix.trim()}\n[/bot_instructions]\n\n${envelope}`
        : envelope;

    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const compactTitle = (
      req.title?.trim() ||
      `${callerLabel} → ${targetProfile.name}: ${req.message.replace(/\s+/g, " ").trim()}`
    ).slice(0, 80);

    const withModeLimit = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
      Effect.provideService(eff, DispatchModeLimit, {
        runtimeMode: effectiveMode,
        interactionMode: "default",
      });

    if (req.followUpThreadId !== undefined) {
      const followUpShell = yield* threads
        .getThreadShell(req.followUpThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        followUpShell === null ||
        followUpShell.deletedAt !== null ||
        followUpShell.projectId !== targetWs.projectId
      ) {
        return yield* new BotError({
          code: "not_found",
          message: `Follow-up collaboration thread "${req.followUpThreadId}" was not found for bot "${targetProfile.name}".`,
        });
      }
      if (
        followUpShell.linkOrigin === undefined ||
        !linkOriginIsFenced(followUpShell.linkOrigin) ||
        (linkOrigin !== undefined && followUpShell.linkOrigin.sessionId !== linkOrigin.sessionId)
      ) {
        return yield* new BotError({
          code: "blocked_by_policy",
          message:
            "Cannot send follow-up from a linked environment to a thread not created by this link.",
        });
      }
      const existingEntry = yield* store
        .getDispatchedThread(req.followUpThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (
        Option.isSome(existingEntry) &&
        existingEntry.value.kind === "bot_collaboration" &&
        existingEntry.value.rootThreadId !== req.callerThreadId
      ) {
        return yield* new BotError({
          code: "blocked_by_policy",
          message: "Cannot send follow-up to collaboration thread owned by another caller.",
        });
      }
      if (Option.isSome(existingEntry)) {
        yield* store
          .upsertDispatchedThread({
            ...existingEntry.value,
            targetBotName: targetProfile.name,
            callerName: req.callerName,
            callerBotId: req.callerBotId ?? existingEntry.value.callerBotId,
            callerEnvironmentId: req.callerEnvironmentId,
            callerEnvironmentLabel:
              req.callerEnvironmentLabel ?? existingEntry.value.callerEnvironmentLabel,
            collaborationKind: req.kind,
            awaitingInput: false,
            status: "running",
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
      } else {
        yield* store
          .upsertDispatchedThread({
            childThreadId: req.followUpThreadId,
            botId: null,
            channelId: null,
            bindingId: null,
            rootThreadId: req.callerThreadId,
            targetProjectId: targetWs.projectId,
            targetEnvironmentId: null,
            targetEnvironmentLabel: null,
            title: followUpShell.title ?? null,
            worktreePath: null,
            kind: "bot_collaboration",
            targetBotId: targetProfile.id,
            targetBotName: targetProfile.name,
            callerName: req.callerName,
            callerBotId: req.callerBotId ?? null,
            callerEnvironmentId: req.callerEnvironmentId,
            callerEnvironmentLabel: req.callerEnvironmentLabel ?? null,
            collaborationKind: req.kind,
            awaitingInput: false,
            hopDepth: nextHopDepth,
            status: "running",
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
      }
      const sent = yield* withModeLimit(
        threads.sendToThread({
          projectId: followUpShell.projectId,
          commandId: CommandId.make(`bot-peer-collab-send:${yield* randomUuidV4}`),
          threadId: followUpShell.id,
          messageId: MessageId.make(`bot-collab-msg:${yield* randomUuidV4}`),
          linkedSender: {
            environmentId: req.callerEnvironmentId,
            threadId: req.callerThreadId,
            title: callerLabel,
          },
          text: fullPrompt,
          attachments: [],
          modelSelection: targetProfile.defaultModelSelection,
          mode: "queue",
          createdBy: "agent",
          creationSource: "mcp",
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new BotError({
              code: "internal",
              message: `Failed to continue collaboration with "${targetProfile.name}": ${String(cause)}`,
            }),
        ),
      );
      yield* onSnapshotChanged().pipe(Effect.ignore);
      return {
        targetBotId: targetProfile.id,
        targetBotName: targetProfile.name,
        targetProjectId: targetWs.projectId,
        modelSelection: targetProfile.defaultModelSelection,
        threadId: followUpShell.id,
        runId: sent.run.id,
        queued: sent.delivery === "queued",
        link: peerInput.linkForThread(followUpShell.id, followUpShell.title),
        kind: req.kind,
        hopDepth: nextHopDepth,
        status: "running",
        next: `End your turn; you will be woken automatically when ${targetProfile.name} replies. Do not poll.`,
      };
    }

    const childThreadId = ThreadId.make(`bot-collab:${yield* randomUuidV4}`);
    const toolOverrides = yield* resolveBotToolOverrides(targetProfile, targetWs.projectId);
    const commandId = CommandId.make(`bot-peer-collab:${yield* randomUuidV4}`);
    const messageId = MessageId.make(`bot-collab-msg:${yield* randomUuidV4}`);

    yield* store
      .upsertDispatchedThread({
        childThreadId,
        botId: null,
        channelId: null,
        bindingId: null,
        rootThreadId: req.callerThreadId,
        targetProjectId: targetWs.projectId,
        targetEnvironmentId: null,
        targetEnvironmentLabel: null,
        title: compactTitle,
        worktreePath: null,
        kind: "bot_collaboration",
        targetBotId: targetProfile.id,
        targetBotName: targetProfile.name,
        callerName: req.callerName,
        callerBotId: req.callerBotId ?? null,
        callerEnvironmentId: req.callerEnvironmentId,
        callerEnvironmentLabel: req.callerEnvironmentLabel ?? null,
        collaborationKind: req.kind,
        awaitingInput: false,
        hopDepth: nextHopDepth,
        status: "running",
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .pipe(Effect.ignore);

    // Keep `linkOrigin` for read-only fencing, mode limits, and followUp ownership checks,
    // but omit `delegatedFrom` so peer bot collaborations are never misclassified as Subagents.
    const launched = yield* withModeLimit(
      launches.launch({
        commandId,
        threadId: childThreadId,
        projectId: targetWs.projectId,
        title: compactTitle,
        titleRenamed: true,
        modelSelection: targetProfile.defaultModelSelection,
        runtimeMode: effectiveMode,
        interactionMode: "default",
        ...(toolOverrides === undefined ? {} : { toolOverrides }),
        ...(linkOrigin === undefined ? {} : { linkOrigin }),
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId,
          text: fullPrompt,
          attachments: [],
        },
        createdBy: "agent",
        creationSource: "mcp",
      }),
    ).pipe(Effect.result);

    if (Result.isFailure(launched)) {
      yield* store
        .upsertDispatchedThread({
          childThreadId,
          botId: null,
          channelId: null,
          bindingId: null,
          rootThreadId: req.callerThreadId,
          targetProjectId: targetWs.projectId,
          targetEnvironmentId: null,
          targetEnvironmentLabel: null,
          title: compactTitle,
          worktreePath: null,
          kind: "bot_collaboration",
          targetBotId: targetProfile.id,
          targetBotName: targetProfile.name,
          callerName: req.callerName,
          callerBotId: req.callerBotId ?? null,
          callerEnvironmentId: req.callerEnvironmentId,
          callerEnvironmentLabel: req.callerEnvironmentLabel ?? null,
          collaborationKind: req.kind,
          awaitingInput: false,
          hopDepth: nextHopDepth,
          status: "failed",
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      return yield* new BotError({
        code: "internal",
        message: `Failed to launch collaboration with "${targetProfile.name}": ${String(launched.failure)}`,
      });
    }

    const launchedRunId =
      launched.success.projection?.runs?.find((r) => r.userMessageId === messageId)?.id ??
      launched.success.projection?.runs?.at(-1)?.id ??
      null;
    yield* onSnapshotChanged().pipe(Effect.ignore);
    return {
      targetBotId: targetProfile.id,
      targetBotName: targetProfile.name,
      targetProjectId: targetWs.projectId,
      modelSelection: targetProfile.defaultModelSelection,
      threadId: launched.success.threadId,
      ...(launchedRunId !== null ? { runId: launchedRunId } : {}),
      queued: false,
      link: peerInput.linkForThread(launched.success.threadId, compactTitle),
      kind: req.kind,
      hopDepth: nextHopDepth,
      status: "running",
      next: `End your turn; you will be woken automatically when ${targetProfile.name} replies. Do not poll.`,
    };
  });

  const requestEscalation = Effect.fn("BotExecutionBridge.requestEscalation")(function* (input: {
    readonly profile: BotProfile;
    readonly channel: BotChannel;
    readonly binding: BotStore.StoredBotSessionBinding;
    readonly targetProjectId: ProjectId;
    readonly targetEnvironmentId?: EnvironmentId | null;
    readonly requestedRuntimeMode: RuntimeMode;
    readonly summary: string;
    readonly prompt: string;
  }) {
    const now = yield* DateTime.now;
    const nowIso = IsoDateTime.make(DateTime.formatIso(now));
    const escalation: BotStore.StoredEscalation = {
      id: BotEscalationId.make(`esc:${yield* randomUuidV4}`),
      botId: input.profile.id,
      channelId: input.channel.id,
      bindingId: input.binding.id,
      rootThreadId: input.binding.threadId,
      targetProjectId: input.targetProjectId,
      targetEnvironmentId: input.targetEnvironmentId ?? null,
      requestedRuntimeMode: input.requestedRuntimeMode,
      summary: input.summary,
      prompt: input.prompt,
      status: "pending",
      launchedThreadId: null,
      createdAt: nowIso,
      expiresAt: IsoDateTime.make(
        DateTime.formatIso(DateTime.add(now, { milliseconds: ESCALATION_TTL_MS })),
      ),
    };
    yield* store.createEscalation(escalation);
    const adapter = getAdapter(input.channel.id);
    if (adapter) {
      const projOpt = yield* projects
        .getById(input.targetProjectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const target = buildReplyTarget(input.channel, input.binding);
      const routeToOwnerDm =
        input.binding.chatKind === "group" &&
        input.channel.config.kind === "feishu" &&
        input.channel.config.groupApprovalRouting === "owner_dm";
      yield* adapter
        .sendEscalationPrompt(
          target,
          {
            escalationId: escalation.id,
            targetProjectLabel: Option.isSome(projOpt)
              ? projOpt.value.title
              : input.targetProjectId,
            requestedRuntimeMode: escalation.requestedRuntimeMode,
            summary: escalation.summary,
          },
          { routeToOwnerDm },
        )
        .pipe(Effect.ignore);
    }
    yield* onSnapshotChanged().pipe(Effect.ignore);
    return escalation;
  });

  const resolveEscalation = Effect.fn("BotExecutionBridge.resolveEscalation")(function* (input: {
    readonly escalationId: BotEscalationId;
    readonly decision: "approve" | "reject";
  }) {
    const escOpt = yield* store.getEscalation(input.escalationId);
    if (Option.isNone(escOpt)) return Option.none<BotStore.StoredEscalation>();
    const esc = escOpt.value;
    if (esc.status !== "pending") return Option.some(esc);
    if (input.decision === "reject") {
      const updated = yield* store.updateEscalationStatus({
        id: esc.id,
        status: "rejected",
      });
      yield* onSnapshotChanged().pipe(Effect.ignore);
      return updated;
    }
    const profileOpt = yield* store.getProfile(esc.botId);
    if (Option.isNone(profileOpt)) return Option.none<BotStore.StoredEscalation>();
    const dispatched = yield* dispatchWorkThread({
      profile: profileOpt.value,
      channelId: esc.channelId,
      bindingId: esc.bindingId,
      rootThreadId: esc.rootThreadId,
      targetProjectId: esc.targetProjectId,
      targetEnvironmentId: esc.targetEnvironmentId,
      runtimeMode: esc.requestedRuntimeMode,
      title: esc.summary.slice(0, 80),
      prompt: esc.prompt,
      useWorktree: true,
    }).pipe(Effect.result);
    if (Result.isFailure(dispatched)) {
      return Option.some(esc);
    }
    const updated = yield* store.updateEscalationStatus({
      id: esc.id,
      status: "approved",
      launchedThreadId: dispatched.success.threadId,
    });
    yield* onSnapshotChanged().pipe(Effect.ignore);
    return updated;
  });

  const handleSlashCommand = makeBotSlashCommandHandler({
    store,
    workspace,
    threads,
    launches,
    projects,
    providers,
    managedPolicy,
    freshThreadConversationKeys,
    captureSessionHighlightsIntoMemory,
    resolveBotToolOverrides,
    onSnapshotChanged,
  });

  const handleAction = Effect.fn("BotExecutionBridge.handleAction")(function* (actionInput: {
    readonly action: BotInboundAction;
    readonly channel: BotChannel;
    readonly profile: BotProfile;
    readonly trust: BotSenderTrust;
  }) {
    const { action } = actionInput;
    if (action.payload.kind === "escalation") {
      const updated = yield* resolveEscalation({
        escalationId: action.payload.escalationId,
        decision: action.payload.decision,
      }).pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(updated)) {
        return { accepted: false, message: "升权请求不存在或已失效。" };
      }
      return {
        accepted: true,
        message:
          action.payload.decision === "approve"
            ? "已批准并在独立工作区启动任务。"
            : "已拒绝该升权请求。",
      };
    }

    const commandId = CommandId.make(`bot-req:${yield* randomUuidV4}`);
    if (action.payload.kind === "approval") {
      const res = yield* threads
        .dispatch({
          type: "runtime-request.respond",
          commandId,
          threadId: action.payload.threadId,
          requestId: action.payload.requestId,
          decision: action.payload.decision,
        })
        .pipe(Effect.result);
      return Result.isSuccess(res)
        ? {
            accepted: true,
            message: action.payload.decision === "decline" ? "已拒绝" : "已批准",
          }
        : { accepted: false, message: "审批提交失败，该请求可能已结束。" };
    }

    const res = yield* threads
      .dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId: action.payload.threadId,
        requestId: action.payload.requestId,
        answers: action.payload.answers,
      })
      .pipe(Effect.result);
    return Result.isSuccess(res)
      ? { accepted: true, message: "回答已提交。" }
      : { accepted: false, message: "提交回答失败，该请求可能已结束。" };
  });

  const flushTrackerIfDue = Effect.fnUntraced(function* (
    tracker: ActiveTurnTracker,
    force = false,
  ) {
    if (!tracker.handle) return;
    const nowMs = yield* Clock.currentTimeMillis;
    if (!force && nowMs - tracker.lastFlushAtMs < PROGRESS_THROTTLE_MS) return;
    const preview = formatForChannel(tracker.target, tracker.previewText.slice(-1_200));
    const tools = tracker.recentTools.slice(-3);
    const sig = `${preview}::${tools.map((t) => `${t.label}:${t.status}`).join("|")}`;
    if (!force && sig === tracker.lastFlushSignature) return;
    const adapter = getAdapter(tracker.channelId);
    if (!adapter) return;
    tracker.lastFlushAtMs = nowMs;
    tracker.lastFlushSignature = sig;
    yield* adapter
      .updateProgress(tracker.target, tracker.handle, {
        statusLabel: tools.some((t) => t.status === "running") ? "执行工具中…" : "生成回复中…",
        previewText: preview,
        recentTools: tools,
      })
      .pipe(Effect.ignore);
  });

  const finalizeRun = Effect.fn("BotExecutionBridge.finalizeRun")(function* (
    threadId: ThreadId,
    runId: RunId,
    outcome: "completed" | "failed" | "interrupted" | "cancelled",
  ) {
    // Terminal `run.updated` events can emit multiple times as metadata settles;
    // guard at entry so each run settles once (deferred runs are un-marked until they actually settle).
    if (finalizedRuns.has(runId)) return;
    finalizedRuns.add(runId);
    if (finalizedRuns.size > 1024) {
      const oldest = finalizedRuns.values().next().value;
      if (oldest !== undefined) finalizedRuns.delete(oldest);
    }

    const tracker = activeTurnsByRun.get(runId);
    if (tracker) {
      activeTurnsByRun.delete(runId);
      if (activeRunsByThread.get(threadId) === runId) {
        activeRunsByThread.delete(threadId);
      }
      const proj = yield* projections
        .getThreadProjection(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const rawText = proj ? extractFinalAssistantText(proj, runId) : tracker.previewText;
      const finalText = formatForChannel(
        tracker.target,
        rawText || (outcome === "completed" ? "（已完成，无文本输出）" : ""),
      );
      const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - tracker.startedAtMs);
      const adapter = getAdapter(tracker.channelId);
      if (adapter) {
        yield* adapter
          .finishTurn(tracker.target, tracker.handle, {
            status: outcome,
            text: finalText,
            durationMs,
            modelLabel: tracker.modelLabel,
            threadId,
            ...(outcome !== "completed" ? { errorDetail: `任务结束状态：${outcome}` } : {}),
          })
          .pipe(Effect.ignore);
      }
      yield* store
        .updateDelivery({
          id: tracker.deliveryId,
          cardStatus:
            outcome === "completed" ? "done" : outcome === "failed" ? "failed" : "interrupted",
        })
        .pipe(Effect.ignore);
      return;
    }

    // Event-driven child work thread completion wake (ZERO polling!), including follow-up turns in dispatched tasks.
    const dispatchedOpt = yield* store
      .getDispatchedThread(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(dispatchedOpt)) {
      const entry = dispatchedOpt.value;
      const proj = yield* projections
        .getThreadProjection(threadId)
        .pipe(Effect.orElseSucceed(() => null));

      // Defer settlement while this dispatched thread still has active child tasks/subagents so
      // run 1 does not prematurely settle and wake upstream before run 2 produces the final summary.
      if (
        outcome === "completed" &&
        (yield* hasActiveBotChildWork({
          threadId,
          projection: proj,
          settledRunId: runId,
          store,
          threads,
          onSnapshotChanged,
        }))
      ) {
        finalizedRuns.delete(runId);
        return;
      }

      const isFollowUp =
        activeFollowUpDispatchedThreads.delete(threadId) || entry.status !== "running";
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      const nextStatus =
        outcome === "completed" ? "completed" : outcome === "failed" ? "failed" : "cancelled";

      const settledRun = proj?.runs.find((r) => r.id === runId);
      const triggerMsg =
        settledRun !== undefined
          ? proj?.messages.find((m) => m.id === settledRun.userMessageId)
          : undefined;
      const triggeredByWake =
        triggerMsg !== undefined && String(triggerMsg.id).startsWith("bot-wake-msg:");
      const summaryText = proj ? extractFinalAssistantText(proj, runId).slice(0, 2_000) : "";
      const targetProject = yield* projects
        .getById(entry.targetProjectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const projectName = Option.isSome(targetProject)
        ? targetProject.value.title
        : entry.targetProjectId;
      const targetBotOpt =
        entry.kind === "bot_collaboration" && entry.targetBotId !== null
          ? yield* store
              .getProfile(entry.targetBotId)
              .pipe(Effect.orElseSucceed(() => Option.none()))
          : Option.none();
      const targetBotName = Option.isSome(targetBotOpt)
        ? targetBotOpt.value.name
        : entry.targetBotName;

      const liveBinding = yield* resolveLiveBindingForDispatched(entry);
      const targetThreadId = Option.isSome(liveBinding)
        ? liveBinding.value.threadId
        : entry.rootThreadId;
      const rotatedToNewSession = targetThreadId !== entry.rootThreadId;
      const alreadyWakesParentNatively =
        !isFollowUp &&
        !rotatedToNewSession &&
        proj?.thread.lineage?.parentThreadId === entry.rootThreadId;
      const blockedByCycle = yield* wouldWakeCreateCycle({
        sourceThreadId: threadId,
        targetThreadId,
        entryRootThreadId: entry.rootThreadId,
        wakeSenderThreadId: triggerMsg?.senderThreadId,
        triggeredByWake,
      });

      // Queue the upstream wake BEFORE flipping this child out of `running` so cross-machine
      // waitForThread never observes a gap where the child is settled and run 2 is not yet queued.
      if (!alreadyWakesParentNatively && !blockedByCycle && targetThreadId !== threadId) {
        const primaryShell = yield* threads
          .getThreadShell(targetThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        const wakeShell =
          primaryShell !== null && primaryShell.deletedAt === null
            ? primaryShell
            : rotatedToNewSession
              ? yield* threads
                  .getThreadShell(entry.rootThreadId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
        if (wakeShell !== null && wakeShell.deletedAt === null) {
          const isRotatedWake = wakeShell.id !== entry.rootThreadId;
          const isCollab = entry.kind === "bot_collaboration";
          const sourceLabel = targetBotName ?? projectName;
          const header = isCollab
            ? isRotatedWake
              ? `[Bot collaboration from earlier session ${isFollowUp ? "follow-up " : ""}${nextStatus}] (From ${sourceLabel}): briefly report the outcome to the user without derailing the current topic.`
              : `[Bot collaboration ${isFollowUp ? "follow-up " : ""}${nextStatus}] (From ${sourceLabel}):`
            : isRotatedWake
              ? `[Background task from earlier session ${isFollowUp ? "follow-up " : ""}${nextStatus}] (${projectName}): briefly report the outcome to the user without derailing the current topic.`
              : isFollowUp
                ? `Dispatched task follow-up ${nextStatus} (${projectName}):`
                : `Dispatched task ${nextStatus} (${projectName}):`;
          yield* threads
            .sendToThread({
              projectId: wakeShell.projectId,
              commandId: CommandId.make(`bot-wake:${yield* randomUuidV4}`),
              threadId: wakeShell.id,
              messageId: MessageId.make(`bot-wake-msg:${yield* randomUuidV4}`),
              senderThreadId: threadId,
              text: `${header}\n\n${summaryText || "(no text output)"}`,
              attachments: [],
              mode: "queue",
              createdBy: "agent",
              creationSource: "server",
            })
            .pipe(Effect.ignore);
        }
      }

      yield* store
        .upsertDispatchedThread({
          ...entry,
          status: nextStatus,
          awaitingInput: false,
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      yield* onSnapshotChanged();

      if (entry.botId !== null) {
        yield* workspace
          .recordDispatchedTaskMemory({
            botId: entry.botId,
            projectName: targetBotName !== null ? `@${targetBotName}` : projectName,
            title: proj?.thread.title ?? targetBotName ?? projectName,
            status: nextStatus,
            summary: summaryText,
            dateIso: nowIso,
          })
          .pipe(Effect.ignore);
      }
      return;
    }

    // Multi-Bot Group Room turn settlement hook.
    if (input.onRoomThreadSettled !== undefined) {
      const proj = yield* projections
        .getThreadProjection(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const roomText = proj ? extractFinalAssistantText(proj, runId) : "";
      const roomResult = yield* input
        .onRoomThreadSettled({
          threadId,
          runId,
          outcome,
          text: roomText,
        })
        .pipe(Effect.orElseSucceed(() => "ignored" as const));
      if (roomResult === "deferred") {
        finalizedRuns.delete(runId);
        return;
      }
      if (roomResult === "settled") {
        return;
      }
    }

    const proj = yield* projections
      .getThreadProjection(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const settledRun = proj?.runs.find((r) => r.id === runId);
    const triggerMessage =
      settledRun !== undefined
        ? proj?.messages.find((m) => m.id === settledRun.userMessageId)
        : undefined;
    const isInboundChannelTurn =
      triggerMessage !== undefined && String(triggerMessage.id).startsWith("bot-msg:");

    // Mirror client-initiated turns back to IM when mirrorClientTurns is enabled.
    let mirroredDirectly = false;
    const bindingOpt = yield* store
      .getActiveBindingByThread(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(bindingOpt) && bindingOpt.value.mirrorClientTurns && !isInboundChannelTurn) {
      const channelOpt = yield* store
        .getChannel(bindingOpt.value.channelId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(channelOpt) && channelOpt.value.enabled) {
        const adapter = getAdapter(channelOpt.value.id);
        if (adapter) {
          const text = proj ? extractFinalAssistantText(proj, runId) : "";
          if (text.length > 0) {
            const target = buildReplyTarget(channelOpt.value, bindingOpt.value);
            yield* adapter
              .finishTurn(target, null, {
                status: outcome,
                text: formatForChannel(target, text),
                threadId,
              })
              .pipe(Effect.ignore);
            mirroredDirectly = true;
          }
        }
      }
    }

    // Proactive scheduled task delivery: when a scheduled task runs inside a Bot's workspace,
    // record its result to MEMORY.md and mirror it to the Bot's active direct IM Home Chat.
    if (proj !== null) {
      if (triggerMessage?.scheduledTaskId !== undefined) {
        const allProfiles = yield* store
          .listProfiles()
          .pipe(Effect.orElseSucceed(() => [] as const));
        const owningBot = allProfiles.find(
          (profile) => profile.workspaceProjectId === proj.thread.projectId,
        );
        if (owningBot !== undefined) {
          const scheduledText = extractFinalAssistantText(proj, runId);
          const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
          yield* workspace
            .recordDispatchedTaskMemory({
              botId: owningBot.id,
              projectName: "Scheduled Task",
              title: proj.thread.title,
              status:
                outcome === "completed"
                  ? "completed"
                  : outcome === "failed"
                    ? "failed"
                    : "cancelled",
              summary: scheduledText.slice(0, 2_000),
              dateIso: nowIso,
            })
            .pipe(Effect.ignore);

          if (!mirroredDirectly && scheduledText.length > 0) {
            const bindings = yield* store
              .listActiveBindings()
              .pipe(Effect.orElseSucceed(() => [] as const));
            const directBinding = bindings.find(
              (b) => b.botId === owningBot.id && b.chatKind === "direct",
            );
            if (directBinding !== undefined) {
              const chOpt = yield* store
                .getChannel(directBinding.channelId)
                .pipe(Effect.orElseSucceed(() => Option.none()));
              if (Option.isSome(chOpt) && chOpt.value.enabled) {
                const adapter = getAdapter(chOpt.value.id);
                if (adapter) {
                  const target = buildReplyTarget(chOpt.value, directBinding);
                  yield* adapter
                    .finishTurn(target, null, {
                      status: outcome,
                      text: formatForChannel(
                        target,
                        `⏰ **${proj.thread.title}**\n\n${scheduledText}`,
                      ),
                      threadId,
                    })
                    .pipe(Effect.ignore);
                }
              }
            }
          }
        }
      }
    }
  });

  const mapSubagentStatusToDispatched = (
    status: OrchestrationV2Subagent["status"],
  ): "running" | "completed" | "failed" | "cancelled" => {
    if (status === "completed") return "completed";
    if (status === "failed") return "failed";
    if (status === "cancelled" || status === "interrupted") return "cancelled";
    return "running";
  };

  const recordBotDispatchedThread = Effect.fnUntraced(function* (params: {
    readonly childThreadId: ThreadId;
    readonly parentThreadId: ThreadId;
    readonly targetProjectId: ProjectId;
    readonly targetEnvironmentId?: EnvironmentId | null;
    readonly targetEnvironmentLabel?: string | null;
    readonly title?: string | null;
    readonly worktreePath: string | null;
    readonly status?: "running" | "completed" | "failed" | "cancelled";
    readonly createdAt?: IsoDateTime;
    readonly updatedAt?: IsoDateTime;
  }) {
    if (params.childThreadId === params.parentThreadId) return null;
    const existingDispatched = yield* store
      .getDispatchedThread(params.childThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(existingDispatched)) return existingDispatched.value.botId;

    // Never register a reverse edge (parent is already a child of childThreadId) or an existing IM Home Chat.
    const reverseDispatched = yield* store
      .getDispatchedThread(params.parentThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (
      Option.isSome(reverseDispatched) &&
      reverseDispatched.value.rootThreadId === params.childThreadId
    ) {
      return null;
    }
    const childHasActiveBinding = yield* store
      .getActiveBindingByThread(params.childThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(childHasActiveBinding)) return null;

    const parentBinding = yield* store
      .getActiveBindingByThread(params.parentThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    let botId: BotId | null = Option.isSome(parentBinding) ? parentBinding.value.botId : null;
    if (botId === null) {
      const parentShell = yield* threads
        .getThreadShell(params.parentThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (parentShell !== null) {
        const allProfiles = yield* store
          .listProfiles()
          .pipe(Effect.orElseSucceed(() => [] as const));
        botId = allProfiles.find((p) => p.workspaceProjectId === parentShell.projectId)?.id ?? null;
      }
    }
    if (botId === null) return null;

    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    yield* store
      .upsertDispatchedThread({
        childThreadId: params.childThreadId,
        botId,
        channelId: Option.isSome(parentBinding) ? parentBinding.value.channelId : null,
        bindingId: Option.isSome(parentBinding) ? parentBinding.value.id : null,
        rootThreadId: params.parentThreadId,
        targetProjectId: params.targetProjectId,
        targetEnvironmentId: params.targetEnvironmentId ?? null,
        targetEnvironmentLabel: params.targetEnvironmentLabel ?? null,
        title: params.title ?? null,
        worktreePath: params.worktreePath,
        kind: "coding",
        targetBotId: null,
        hopDepth: 0,
        status: params.status ?? "running",
        createdAt: params.createdAt ?? nowIso,
        updatedAt: params.updatedAt ?? nowIso,
      })
      .pipe(Effect.ignore);
    yield* onSnapshotChanged();
    return botId;
  });

  /**
   * Track and settle cross-machine tasks delegated to a linked environment (`remoteChild`).
   * Because the child thread runs on the remote host, no local `thread.created` or child `run.updated`
   * fires here; the parent Bot thread receives `subagent.updated` events instead.
   */
  const syncRemoteSubagentDispatched = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    subagent: OrchestrationV2Subagent,
    options?: { readonly notifyMemory?: boolean },
  ) {
    if (subagent.origin !== "app_owned" || subagent.remoteChild === undefined) return false;
    const remote = subagent.remoteChild;
    const childThreadId = remote.threadId;
    const nextStatus = mapSubagentStatusToDispatched(subagent.status);
    const title = subagent.title ?? remote.title ?? null;
    const existingOpt = yield* store
      .getDispatchedThread(childThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const startedIso = subagent.startedAt
      ? IsoDateTime.make(DateTime.formatIso(subagent.startedAt))
      : nowIso;
    const updatedIso = IsoDateTime.make(DateTime.formatIso(subagent.updatedAt));

    if (Option.isNone(existingOpt)) {
      const botId = yield* recordBotDispatchedThread({
        childThreadId,
        parentThreadId,
        targetProjectId: ProjectId.make(`remote:${remote.environmentId}`),
        targetEnvironmentId: remote.environmentId,
        targetEnvironmentLabel: remote.label,
        title,
        worktreePath: null,
        status: nextStatus,
        createdAt: startedIso,
        updatedAt: updatedIso,
      });
      if (botId !== null && nextStatus !== "running" && options?.notifyMemory !== false) {
        yield* workspace
          .recordDispatchedTaskMemory({
            botId,
            projectName: remote.label,
            title: title ?? remote.label,
            status: nextStatus,
            summary: (subagent.result ?? "").slice(0, 2_000),
            dateIso: updatedIso,
          })
          .pipe(Effect.ignore);
      }
      return botId !== null;
    }

    const existing = existingOpt.value;
    const metadataChanged =
      existing.status !== nextStatus ||
      (title !== null && title !== existing.title) ||
      existing.targetEnvironmentId !== remote.environmentId ||
      existing.targetEnvironmentLabel !== remote.label;
    if (!metadataChanged) return false;

    const settledNow = existing.status === "running" && nextStatus !== "running";
    yield* store
      .upsertDispatchedThread({
        ...existing,
        targetEnvironmentId: remote.environmentId,
        targetEnvironmentLabel: remote.label,
        title: title ?? existing.title,
        status: nextStatus,
        updatedAt: updatedIso,
      })
      .pipe(Effect.ignore);
    yield* onSnapshotChanged();

    if (settledNow && existing.botId !== null && options?.notifyMemory !== false) {
      const memorySource =
        existing.kind === "bot_collaboration"
          ? `Bot collaboration (${existing.targetEnvironmentLabel ?? remote.label})`
          : remote.label;
      yield* workspace
        .recordDispatchedTaskMemory({
          botId: existing.botId,
          projectName: memorySource,
          title: title ?? existing.title ?? remote.label,
          status: nextStatus,
          summary: (subagent.result ?? "").slice(0, 2_000),
          dateIso: updatedIso,
        })
        .pipe(Effect.ignore);
    }
    return true;
  });

  const maybeSettleDeferredParent = Effect.fnUntraced(function* (parentThreadId: ThreadId) {
    const parentDispatched = yield* store
      .getDispatchedThread(parentThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const hasRunningDispatched =
      Option.isSome(parentDispatched) && parentDispatched.value.status === "running";
    const parentRoomMsg =
      !hasRunningDispatched && input.onRoomThreadSettled !== undefined
        ? yield* store
            .getRoomMessageByDispatchedThread(parentThreadId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
        : Option.none();
    const hasRunningRoomMsg =
      Option.isSome(parentRoomMsg) && parentRoomMsg.value.status === "running";
    if (!hasRunningDispatched && !hasRunningRoomMsg) return;

    const parentProj = yield* projections
      .getThreadProjection(parentThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (parentProj === null || parentProj.thread.deletedAt !== null) {
      if (hasRunningDispatched) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* store
          .upsertDispatchedThread({
            ...parentDispatched.value,
            status: "cancelled",
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
        yield* onSnapshotChanged();
      }
      return;
    }

    const latestRun = parentProj.runs.at(-1);
    if (latestRun === undefined) return;
    if (
      latestRun.status !== "completed" &&
      latestRun.status !== "failed" &&
      latestRun.status !== "interrupted" &&
      latestRun.status !== "cancelled"
    ) {
      return;
    }
    if (
      latestRun.status === "completed" &&
      (yield* hasActiveBotChildWork({
        threadId: parentThreadId,
        projection: parentProj,
        settledRunId: latestRun.id,
        store,
        threads,
        onSnapshotChanged,
      }))
    ) {
      return;
    }
    yield* finalizeRun(parentThreadId, latestRun.id, latestRun.status);
  });

  const handleThreadDeleted = Effect.fnUntraced(function* (deletedThreadId: ThreadId) {
    const dispatchedOpt = yield* store
      .getDispatchedThread(deletedThreadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(dispatchedOpt) && dispatchedOpt.value.status === "running") {
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      yield* store
        .upsertDispatchedThread({
          ...dispatchedOpt.value,
          status: "cancelled",
          updatedAt: nowIso,
        })
        .pipe(Effect.ignore);
      yield* onSnapshotChanged();
      yield* maybeSettleDeferredParent(dispatchedOpt.value.rootThreadId);
    }

    if (input.onRoomThreadSettled !== undefined) {
      const roomMsg = yield* store
        .getRoomMessageByDispatchedThread(deletedThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(roomMsg) && roomMsg.value.status === "running") {
        yield* input
          .onRoomThreadSettled({
            threadId: deletedThreadId,
            runId: RunId.make(`deleted:${deletedThreadId}`),
            outcome: "cancelled",
            text: "",
          })
          .pipe(Effect.ignore);
      }
    }
  });

  const handleDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    if (event.type === "thread.deleted") {
      yield* handleThreadDeleted(event.threadId);
      return;
    }

    // Auto-track child threads spawned via native delegate_task (lineage.parentThreadId).
    if (event.type === "thread.created") {
      const parentThreadId = event.payload.lineage?.parentThreadId ?? null;
      if (parentThreadId !== null) {
        yield* recordBotDispatchedThread({
          childThreadId: event.threadId,
          parentThreadId,
          targetProjectId: event.payload.projectId,
          title: event.payload.title || null,
          worktreePath: event.payload.worktreePath,
        });
      }
      return;
    }

    // Auto-track cross-machine delegated tasks (`remoteChild`) on linked environments.
    if (event.type === "subagent.updated") {
      if (event.payload.origin === "app_owned" && event.payload.remoteChild !== undefined) {
        yield* syncRemoteSubagentDispatched(event.threadId, event.payload);
      }
      return;
    }

    // Auto-track coding threads launched from a Bot via MCP t3_thread_launch (senderThreadId on initial user message).
    // Strictly require creationSource === "mcp" and exclude bot-wake-msg:* callbacks so wakes never create reverse edges.
    if (
      event.type === "message.updated" &&
      event.payload.role === "user" &&
      event.payload.createdBy === "agent" &&
      event.payload.creationSource === "mcp" &&
      !String(event.payload.id).startsWith("bot-wake-msg:") &&
      event.payload.senderThreadId !== undefined &&
      event.payload.senderThreadId !== event.threadId
    ) {
      const childShell = yield* threads
        .getThreadShell(event.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (childShell !== null) {
        yield* recordBotDispatchedThread({
          childThreadId: event.threadId,
          parentThreadId: event.payload.senderThreadId,
          targetProjectId: childShell.projectId,
          worktreePath: childShell.worktreePath,
        });
      }
    }

    // Settle dispatched tasks and active turns directly on terminal run.updated events too so status
    // never stalls even if milestone delivery lags.
    if (
      event.type === "run.updated" &&
      event.payload.completedAt !== null &&
      (event.payload.status === "completed" ||
        event.payload.status === "failed" ||
        event.payload.status === "interrupted" ||
        event.payload.status === "cancelled")
    ) {
      yield* finalizeRun(event.threadId, event.payload.id, event.payload.status);
    }

    // Mark a previously settled dispatched coding task as running again when the user continues chatting in it.
    if (event.type === "run.created") {
      const dispatchedOpt = yield* store
        .getDispatchedThread(event.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(dispatchedOpt) && dispatchedOpt.value.status !== "running") {
        activeFollowUpDispatchedThreads.add(event.threadId);
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* store
          .upsertDispatchedThread({
            ...dispatchedOpt.value,
            status: "running",
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
        yield* onSnapshotChanged();
      }
    }

    const activeRunId = activeRunsByThread.get(event.threadId);
    if (activeRunId === undefined) return;
    const tracker = activeTurnsByRun.get(activeRunId);
    if (!tracker) return;

    if (event.type === "message.updated") {
      if (event.payload.role === "assistant" && event.payload.runId === tracker.runId) {
        tracker.previewText = event.payload.text;
        yield* flushTrackerIfDue(tracker);
      }
      return;
    }

    if (event.type === "turn-item.updated") {
      const summary = summarizeTurnItem(event.payload);
      if (summary) {
        const idx = tracker.recentTools.findIndex((t) => t.label === summary.label);
        if (idx >= 0) {
          tracker.recentTools[idx] = summary;
        } else {
          tracker.recentTools.push(summary);
          if (tracker.recentTools.length > 6) tracker.recentTools.shift();
        }
        yield* flushTrackerIfDue(tracker);
      }
    }
  });

  const handleMilestone = Effect.fnUntraced(function* (event: MilestoneEvent) {
    if (event.threadId === null) return;

    // Run settlement is driven strictly by ordered `streamDomainEvents` (`run.updated`) so child
    // dispatch tracking (`message.updated`/`thread.created`) always precedes parent `finalizeRun`.
    if (event.type === "thread.run_settled") {
      return;
    }

    if (event.type === "thread.needs_input") {
      const dispatchedForInput = yield* store
        .getDispatchedThread(event.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (
        Option.isSome(dispatchedForInput) &&
        dispatchedForInput.value.status === "running" &&
        !dispatchedForInput.value.awaitingInput
      ) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* store
          .upsertDispatchedThread({
            ...dispatchedForInput.value,
            awaitingInput: true,
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
        yield* onSnapshotChanged().pipe(Effect.ignore);
      }

      const rootInfo = yield* findRootBindingForThread(event.threadId, event.parentThreadId);
      if (Option.isNone(rootInfo)) return;
      const { binding, isChild } = rootInfo.value;
      const channelOpt = yield* store
        .getChannel(binding.channelId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(channelOpt) || !channelOpt.value.enabled) return;
      const adapter = getAdapter(channelOpt.value.id);
      if (!adapter) return;

      const req = yield* projections
        .getRuntimeRequest(event.threadId, event.requestId)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (!req) return;

      const target = buildReplyTarget(channelOpt.value, binding);
      const routeToOwnerDm =
        binding.chatKind === "group" &&
        channelOpt.value.config.kind === "feishu" &&
        channelOpt.value.config.groupApprovalRouting === "owner_dm";

      const detail = formatForChannel(target, `${req.kind} 请求需要确认（ID: ${req.id}）`);
      const handle = yield* adapter
        .sendApprovalPrompt(
          target,
          {
            threadId: event.threadId,
            requestId: event.requestId,
            kind: event.kind,
            title: event.kind === "approval" ? `需要操作审批 (${req.kind})` : "Agent 提问",
            detail,
            ...(isChild ? { sourceLabel: `子任务 Thread: ${event.threadId}` } : {}),
          },
          { routeToOwnerDm },
        )
        .pipe(Effect.orElseSucceed(() => null));

      if (handle) {
        approvalCards.set(`${event.threadId}:${event.requestId}`, {
          channelId: channelOpt.value.id,
          target,
          handle,
        });
      }
      return;
    }

    if (event.type === "thread.input_resolved") {
      const dispatchedForResolved = yield* store
        .getDispatchedThread(event.threadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(dispatchedForResolved) && dispatchedForResolved.value.awaitingInput) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* store
          .upsertDispatchedThread({
            ...dispatchedForResolved.value,
            awaitingInput: false,
            updatedAt: nowIso,
          })
          .pipe(Effect.ignore);
        yield* onSnapshotChanged().pipe(Effect.ignore);
      }

      const key = `${event.threadId}:${event.requestId}`;
      const card = approvalCards.get(key);
      if (!card) return;
      approvalCards.delete(key);
      const adapter = getAdapter(card.channelId);
      if (!adapter) return;
      const label =
        event.resolution === "resolved"
          ? "该审批/提问已在客户端或渠道中处理完成。"
          : `该请求已结束（${event.resolution}）。`;
      yield* adapter.resolveApprovalPrompt(card.target, card.handle, label).pipe(Effect.ignore);
    }
  });

  /** Startup crash recovery: resolve any Feishu cards left in 'streaming' state across restarts. */
  const recoverStreamingDeliveries = Effect.fn("BotExecutionBridge.recoverStreamingDeliveries")(
    function* () {
      const stuck = yield* store.listStreamingDeliveries().pipe(Effect.orElseSucceed(() => []));
      for (const delivery of stuck) {
        if (delivery.threadId === null || delivery.runId === null) {
          yield* store
            .updateDelivery({ id: delivery.id, cardStatus: "interrupted" })
            .pipe(Effect.ignore);
          continue;
        }
        const channelOpt = yield* store
          .getChannel(delivery.channelId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        const bindingOpt = yield* store
          .getActiveBindingByThread(delivery.threadId)
          .pipe(Effect.orElseSucceed(() => Option.none()));
        const adapter = getAdapter(delivery.channelId);
        const runOpt = yield* projections
          .getRun(delivery.threadId, delivery.runId)
          .pipe(Effect.orElseSucceed(() => undefined));

        const target =
          Option.isSome(channelOpt) && Option.isSome(bindingOpt)
            ? buildReplyTarget(channelOpt.value, bindingOpt.value)
            : null;
        const handle =
          delivery.replyMessageId !== null && target !== null
            ? { messageId: delivery.replyMessageId, chatId: target.chatId }
            : null;

        if (runOpt && runOpt.status === "completed") {
          const proj = yield* projections
            .getThreadProjection(delivery.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          const text = proj ? extractFinalAssistantText(proj, delivery.runId) : "";
          if (adapter && target) {
            yield* adapter
              .finishTurn(target, handle, {
                status: "completed",
                text: formatForChannel(target, text || "（任务已在服务重启前完成）"),
                threadId: delivery.threadId,
              })
              .pipe(Effect.ignore);
          }
          yield* store.updateDelivery({ id: delivery.id, cardStatus: "done" }).pipe(Effect.ignore);
        } else if (runOpt && ThreadManagement.isActiveRun(runOpt) && Option.isSome(bindingOpt)) {
          // Re-attach live streaming if the run is still active after startup.
          if (target) {
            const tracker: ActiveTurnTracker = {
              deliveryId: delivery.id,
              channelId: delivery.channelId,
              botId: bindingOpt.value.botId,
              bindingId: bindingOpt.value.id,
              threadId: delivery.threadId,
              runId: delivery.runId,
              target,
              handle,
              startedAtMs: yield* Clock.currentTimeMillis,
              modelLabel: "",
              previewText: "",
              recentTools: [],
              lastFlushAtMs: 0,
              lastFlushSignature: "",
            };
            activeTurnsByRun.set(delivery.runId, tracker);
            activeRunsByThread.set(delivery.threadId, delivery.runId);
          }
        } else {
          if (adapter && target) {
            yield* adapter
              .finishTurn(target, handle, {
                status: "interrupted",
                text: "",
                threadId: delivery.threadId,
                errorDetail: "服务已重启，该任务已中断，请重新发送消息继续。",
              })
              .pipe(Effect.ignore);
          }
          yield* store
            .updateDelivery({ id: delivery.id, cardStatus: "interrupted" })
            .pipe(Effect.ignore);
        }
      }
    },
  );

  /** Startup reconciliation: heal any dispatched threads whose underlying run already settled, and backfill remote subagents. */
  const reconcileRunningDispatchedThreads = Effect.fn(
    "BotExecutionBridge.reconcileRunningDispatchedThreads",
  )(function* () {
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    let changed = false;

    // Reconcile in bottom-up passes so settled/deleted child threads update before parent
    // `bot-collab` threads check whether they still have active child work.
    for (let pass = 0; pass < MAX_LINEAGE_WALK_HOPS; pass += 1) {
      const recent = yield* store
        .listRecentDispatchedThreads(100)
        .pipe(Effect.orElseSucceed(() => []));
      let passChanged = false;
      for (const entry of recent) {
        if (entry.status !== "running") continue;
        if (entry.targetEnvironmentId !== null) {
          const rootProj = yield* projections
            .getThreadProjection(entry.rootThreadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (rootProj === null || rootProj.thread.deletedAt !== null) {
            yield* store
              .upsertDispatchedThread({ ...entry, status: "cancelled", updatedAt: nowIso })
              .pipe(Effect.ignore);
            passChanged = true;
            continue;
          }
          const matchingRemote = rootProj.subagents.find(
            (subagent) => subagent.remoteChild?.threadId === entry.childThreadId,
          );
          if (matchingRemote) {
            const updated = yield* syncRemoteSubagentDispatched(
              entry.rootThreadId,
              matchingRemote,
              {
                notifyMemory: false,
              },
            );
            if (updated) passChanged = true;
          } else {
            yield* followRemoteDispatchedThread(entry.childThreadId);
          }
          continue;
        }
        const shell = yield* threads
          .getThreadShell(entry.childThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell === null || shell.deletedAt !== null) {
          yield* store
            .upsertDispatchedThread({ ...entry, status: "cancelled", updatedAt: nowIso })
            .pipe(Effect.ignore);
          passChanged = true;
          continue;
        }
        if (shell.latestRunId === null) continue;
        const run = yield* projections
          .getRun(entry.childThreadId, shell.latestRunId)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (
          run !== undefined &&
          (run.status === "completed" ||
            run.status === "failed" ||
            run.status === "interrupted" ||
            run.status === "cancelled")
        ) {
          if (run.status === "completed") {
            const childProj = yield* projections
              .getThreadProjection(entry.childThreadId)
              .pipe(Effect.orElseSucceed(() => null));
            const stillHasActiveChildren = yield* hasActiveBotChildWork({
              threadId: entry.childThreadId,
              projection: childProj,
              settledRunId: run.id,
              store,
              threads,
              healDeletedChildren: false,
            });
            if (stillHasActiveChildren) {
              continue;
            }
          }
          const nextStatus =
            run.status === "completed"
              ? "completed"
              : run.status === "failed"
                ? "failed"
                : "cancelled";
          yield* store
            .upsertDispatchedThread({ ...entry, status: nextStatus, updatedAt: nowIso })
            .pipe(Effect.ignore);
          passChanged = true;
        }
      }
      if (passChanged) {
        changed = true;
      } else {
        break;
      }
    }

    // Backfill cross-machine remote subagents from recent Bot workspace threads (covers tasks
    // dispatched before remoteChild tracking was enabled).
    const profiles = yield* store.listProfiles().pipe(Effect.orElseSucceed(() => [] as const));
    for (const profile of profiles) {
      const workspaceThreads = yield* projections
        .listActiveThreads(profile.workspaceProjectId)
        .pipe(Effect.orElseSucceed(() => [] as const));
      const sortedThreads = [...workspaceThreads]
        .toSorted(
          (a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt),
        )
        .slice(0, 10);
      for (const wsThread of sortedThreads) {
        const proj = yield* projections
          .getThreadProjection(wsThread.id)
          .pipe(Effect.orElseSucceed(() => null));
        if (!proj) continue;
        for (const subagent of proj.subagents) {
          if (subagent.origin === "app_owned" && subagent.remoteChild !== undefined) {
            const added = yield* syncRemoteSubagentDispatched(wsThread.id, subagent, {
              notifyMemory: false,
            });
            if (added) changed = true;
          }
        }
      }
    }

    if (changed) {
      yield* onSnapshotChanged().pipe(Effect.ignore);
    }
  });

  const startEventListeners = Effect.fn("BotExecutionBridge.startEventListeners")(function* () {
    yield* Effect.forkIn(scope)(
      eventSink !== undefined
        ? runDurableBotEventLoop({
            store,
            eventSink,
            handleEvent: handleDomainEvent,
          })
        : threads.streamDomainEvents.pipe(
            Stream.runForEach((event) => handleDomainEvent(event)),
            Effect.catchCause((cause) =>
              Effect.logWarning("Bot domain event stream ended", { cause }),
            ),
          ),
    );
    // Subscribe inside the forked fiber's Effect.scoped so the PubSub subscription stays alive for
    // the full lifetime of BotService rather than closing when the startup setup fiber completes.
    yield* Effect.forkIn(scope)(
      Effect.scoped(
        milestones
          .subscribe()
          .pipe(Effect.flatMap(Stream.runForEach((event) => handleMilestone(event)))),
      ).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Bot milestone stream ended", { cause })),
      ),
    );
  });

  return {
    executeTurn,
    handleSlashCommand,
    handleAction,
    dispatchWorkThread,
    inspectCallerCollaborationContext,
    recordRemoteBotCollaboration,
    recordRemoteDispatchedTask,
    resumeRemoteDispatchedTask,
    followRemoteBotCollaboration,
    followRemoteDispatchedThread,
    askBot,
    askBotFromPeer,
    requestEscalation,
    resolveEscalation,
    resolveBotToolOverrides,
    captureSessionHighlightsIntoMemory,
    recoverStreamingDeliveries,
    reconcileRunningDispatchedThreads,
    startEventListeners,
  };
}
