import {
  BotBindingId,
  BotChannel,
  BotChannelId,
  BotChannelStatus,
  type BotCollaborationKind,
  type BotDeleteChannelInput,
  type BotDeleteChannelResult,
  type BotDeleteProfileInput,
  type BotDeleteProfileResult,
  type BotDeleteRoomInput,
  type BotDeleteRoomResult,
  type BotDeleteWorkspaceFileInput,
  type BotDeleteWorkspaceFileResult,
  BotError,
  BotId,
  type BotListDeliveriesInput,
  type BotListDeliveriesResult,
  type BotListRoomMessagesInput,
  type BotListRoomMessagesResult,
  type BotListWorkspaceFilesInput,
  type BotListWorkspaceFilesResult,
  type BotMcpAskResult,
  type BotMcpListResult,
  type BotMcpPeerAskInput,
  type BotMcpPeerAskResult,
  type BotMcpSummary,
  type BotOpenMainThreadInput,
  type BotOpenMainThreadResult,
  BotProfile,
  type BotReadWorkspaceFileInput,
  type BotReadWorkspaceFileResult,
  type BotResolveEscalationInput,
  type BotResolveEscalationResult,
  type BotResolvePairingInput,
  type BotResolvePairingResult,
  type BotRoom,
  BotRoomId,
  type BotRotateExternalTokenInput,
  type BotRotateExternalTokenResult,
  type BotSenderTrust,
  type BotSendRoomMessageInput,
  type BotSendRoomMessageResult,
  type BotSetChannelEnabledInput,
  type BotSetMirroringInput,
  type BotSetMirroringResult,
  type BotSnapshot,
  type BotTestChannelInput,
  type BotTestChannelResult,
  type BotUnbindSessionInput,
  type BotUnbindSessionResult,
  type BotUpsertChannelInput,
  type BotUpsertChannelResult,
  type BotUpsertProfileInput,
  type BotUpsertProfileResult,
  type BotUpsertRoomInput,
  type BotUpsertRoomResult,
  type BotWriteWorkspaceFileInput,
  type BotWriteWorkspaceFileResult,
  CommandId,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_DISPATCH_POLICY,
  DEFAULT_BOT_QUOTA_POLICY,
  DEFAULT_BOT_SESSION_POLICY,
  DEFAULT_BOT_TOOL_BINDING,
  type EnvironmentId,
  IsoDateTime,
  type ModelSelection,
  type FeishuChannelConfig,
  type OrchestrationV2LinkOrigin,
  type ProjectId,
  type RunId,
  type RuntimeMode,
  type TelegramChannelConfig,
  type ThreadId,
  isRuntimeModeAbove,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeBotExecutionBridge } from "./BotExecutionBridge.ts";
import { botRoomThreadId, makeBotRoomCoordinator } from "./BotRoomCoordinator.ts";
import { makeBotRouter } from "./BotRouter.ts";
import * as BotStore from "./BotStore.ts";
import * as BotWorkspaceService from "./BotWorkspaceService.ts";
import type { BotChannelAdapter, BotChannelRuntimeError } from "./ChannelAdapter.ts";
import {
  type FeishuAdapterSecrets,
  makeFeishuChannelAdapter,
} from "./channels/feishu/FeishuAdapter.ts";
import {
  type TelegramAdapterSecrets,
  makeTelegramChannelAdapter,
} from "./channels/telegram/TelegramAdapter.ts";

const feishuSecretKey = (channelId: BotChannelId) => `bot-channel-${channelId}-feishu-secret`;
const telegramSecretKey = (channelId: BotChannelId) => `bot-channel-${channelId}-telegram-secret`;
const externalTokenHashKey = (channelId: BotChannelId) => `bot-channel-${channelId}-api-token-hash`;

const toInternalBotError = (message: string) => () => new BotError({ code: "internal", message });

const FeishuStoredSecretsSchema = Schema.Struct({
  appSecret: Schema.String,
  encryptKey: Schema.optional(Schema.NullOr(Schema.String)),
  verificationToken: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeFeishuSecretsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FeishuStoredSecretsSchema),
);
const TelegramStoredSecretsSchema = Schema.Struct({
  botToken: Schema.String,
});
const decodeTelegramSecretsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TelegramStoredSecretsSchema),
);
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface RunningChannelEntry {
  readonly adapter: BotChannelAdapter;
  readonly fiber: Fiber.Fiber<void, BotChannelRuntimeError>;
}

export class BotService extends Context.Service<
  BotService,
  {
    readonly subscribe: () => Stream.Stream<BotSnapshot, BotError>;
    readonly snapshot: () => Effect.Effect<BotSnapshot, BotError>;
    readonly upsertProfile: (
      input: BotUpsertProfileInput,
    ) => Effect.Effect<BotUpsertProfileResult, BotError>;
    readonly deleteProfile: (
      input: BotDeleteProfileInput,
    ) => Effect.Effect<BotDeleteProfileResult, BotError>;
    readonly upsertChannel: (
      input: BotUpsertChannelInput,
    ) => Effect.Effect<BotUpsertChannelResult, BotError>;
    readonly deleteChannel: (
      input: BotDeleteChannelInput,
    ) => Effect.Effect<BotDeleteChannelResult, BotError>;
    readonly setChannelEnabled: (
      input: BotSetChannelEnabledInput,
    ) => Effect.Effect<BotUpsertChannelResult, BotError>;
    readonly testChannel: (
      input: BotTestChannelInput,
    ) => Effect.Effect<BotTestChannelResult, BotError>;
    readonly resolvePairing: (
      input: BotResolvePairingInput,
    ) => Effect.Effect<BotResolvePairingResult, BotError>;
    readonly resolveEscalation: (
      input: BotResolveEscalationInput,
    ) => Effect.Effect<BotResolveEscalationResult, BotError>;
    readonly listDeliveries: (
      input: BotListDeliveriesInput,
    ) => Effect.Effect<BotListDeliveriesResult, BotError>;
    readonly unbindSession: (
      input: BotUnbindSessionInput,
    ) => Effect.Effect<BotUnbindSessionResult, BotError>;
    readonly setMirroring: (
      input: BotSetMirroringInput,
    ) => Effect.Effect<BotSetMirroringResult, BotError>;
    readonly rotateExternalToken: (
      input: BotRotateExternalTokenInput,
    ) => Effect.Effect<BotRotateExternalTokenResult, BotError>;
    readonly openMainThread: (
      input: BotOpenMainThreadInput,
    ) => Effect.Effect<BotOpenMainThreadResult, BotError>;
    readonly upsertRoom: (
      input: BotUpsertRoomInput,
    ) => Effect.Effect<BotUpsertRoomResult, BotError>;
    readonly deleteRoom: (
      input: BotDeleteRoomInput,
    ) => Effect.Effect<BotDeleteRoomResult, BotError>;
    readonly listRoomMessages: (
      input: BotListRoomMessagesInput,
    ) => Effect.Effect<BotListRoomMessagesResult, BotError>;
    readonly sendRoomMessage: (
      input: BotSendRoomMessageInput,
    ) => Effect.Effect<BotSendRoomMessageResult, BotError>;
    readonly listWorkspaceFiles: (
      input: BotListWorkspaceFilesInput,
    ) => Effect.Effect<BotListWorkspaceFilesResult, BotError>;
    readonly readWorkspaceFile: (
      input: BotReadWorkspaceFileInput,
    ) => Effect.Effect<BotReadWorkspaceFileResult, BotError>;
    readonly writeWorkspaceFile: (
      input: BotWriteWorkspaceFileInput,
    ) => Effect.Effect<BotWriteWorkspaceFileResult, BotError>;
    readonly deleteWorkspaceFile: (
      input: BotDeleteWorkspaceFileInput,
    ) => Effect.Effect<BotDeleteWorkspaceFileResult, BotError>;
    readonly resolveBotForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<BotProfile | null, BotError>;
    readonly createBotFromFactory: (input: {
      readonly callerThreadId: ThreadId;
      readonly callerRuntimeMode: RuntimeMode;
      readonly name: string;
      readonly rolePrompt: string;
      readonly modelSelection?: ModelSelection | undefined;
      readonly maxRuntimeMode?: RuntimeMode | undefined;
    }) => Effect.Effect<
      { readonly profile: BotProfile; readonly mainThreadId: ThreadId },
      BotError
    >;
    readonly updateBotFromFactory: (input: {
      readonly botId: BotId;
      readonly name?: string | undefined;
      readonly systemPromptPrefix?: string | null | undefined;
      readonly enabled?: boolean | undefined;
    }) => Effect.Effect<{ readonly profile: BotProfile }, BotError>;
    readonly listBotsForMcp: (input: {
      readonly callerThreadId?: ThreadId | undefined;
      readonly includeDisabled?: boolean | undefined;
    }) => Effect.Effect<BotMcpListResult, BotError>;
    readonly getDispatchedThread: (
      childThreadId: ThreadId,
    ) => Effect.Effect<Option.Option<BotStore.StoredDispatchedThread>, BotError>;
    readonly inspectCallerCollaborationContext: (input: {
      readonly callerThreadId: ThreadId;
      readonly localEnvironmentId?: EnvironmentId | undefined;
    }) => Effect.Effect<
      {
        readonly callerBot: BotProfile | null;
        readonly callerBinding: Option.Option<BotStore.StoredBotSessionBinding>;
        readonly callerName: string;
        readonly callerHopDepth: number;
        readonly ancestorBotKeys: ReadonlyArray<string>;
        readonly originTrust: BotSenderTrust;
      },
      BotError
    >;
    readonly recordRemoteBotCollaboration: (input: {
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
    }) => Effect.Effect<void, BotError>;
    readonly recordRemoteDispatchedTask: (input: {
      readonly childThreadId: ThreadId;
      readonly callerThreadId: ThreadId;
      readonly targetProjectId: ProjectId;
      readonly targetEnvironmentId: EnvironmentId;
      readonly targetEnvironmentLabel?: string | null;
      readonly title?: string | null;
      readonly remoteRunId?: RunId | null;
    }) => Effect.Effect<boolean, BotError>;
    readonly resumeRemoteDispatchedTask: (input: {
      readonly childThreadId: ThreadId;
      readonly targetEnvironmentId: EnvironmentId;
      readonly remoteRunId?: RunId | null;
    }) => Effect.Effect<boolean, BotError>;
    readonly askBot: (input: {
      readonly callerThreadId: ThreadId;
      readonly callerRuntimeMode: RuntimeMode;
      readonly localEnvironmentId?: EnvironmentId | undefined;
      readonly targetBot: string;
      readonly kind: BotCollaborationKind;
      readonly message: string;
      readonly title?: string | undefined;
      readonly followUpThreadId?: ThreadId | undefined;
      readonly linkForThread: (threadId: ThreadId, title?: string) => string;
    }) => Effect.Effect<BotMcpAskResult, BotError>;
    readonly askBotFromPeer: (input: {
      readonly input: BotMcpPeerAskInput;
      readonly callerRuntimeMode: RuntimeMode;
      readonly localEnvironmentId: EnvironmentId;
      readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
      readonly linkForThread: (threadId: ThreadId, title?: string) => string;
    }) => Effect.Effect<BotMcpPeerAskResult, BotError>;
  }
>()("t3/bot/BotService") {}

export type BotServiceShape = BotService["Service"];

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const workspace = yield* BotWorkspaceService.BotWorkspaceService;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const milestones = yield* MilestoneHub.MilestoneHub;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const peerForwardingOpt = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const peerLinksOpt = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  const serverEnvironmentOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const eventSinkOpt = yield* Effect.serviceOption(EventSink.EventSinkV2);
  const scheduledTasksOpt = yield* Effect.serviceOption(ScheduledTasks.ScheduledTaskService);
  const localEnvInfo = Option.isSome(serverEnvironmentOpt)
    ? yield* serverEnvironmentOpt.value.getDescriptor.pipe(
        Effect.map((descriptor) => ({
          environmentId: descriptor.environmentId,
          label: descriptor.label,
        })),
        Effect.orElseSucceed(() => null),
      )
    : null;

  const pubsub = yield* PubSub.sliding<BotSnapshot>(32);
  const runningChannels = new Map<BotChannelId, RunningChannelEntry>();
  const channelStatuses = new Map<BotChannelId, BotChannelStatus>();

  const readFeishuSecrets = Effect.fn("BotService.readFeishuSecrets")(function* (
    channelId: BotChannelId,
  ) {
    const rawOpt = yield* secrets
      .get(feishuSecretKey(channelId))
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(rawOpt)) return null;
    const parsed = yield* decodeFeishuSecretsJson(new TextDecoder().decode(rawOpt.value)).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (!parsed || !parsed.appSecret) return null;
    return {
      appSecret: parsed.appSecret,
      encryptKey: parsed.encryptKey ?? null,
      verificationToken: parsed.verificationToken ?? null,
    } satisfies FeishuAdapterSecrets;
  });

  const readTelegramSecrets = Effect.fn("BotService.readTelegramSecrets")(function* (
    channelId: BotChannelId,
  ) {
    const rawOpt = yield* secrets
      .get(telegramSecretKey(channelId))
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(rawOpt)) return null;
    const parsed = yield* decodeTelegramSecretsJson(new TextDecoder().decode(rawOpt.value)).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (!parsed || !parsed.botToken) return null;
    return { botToken: parsed.botToken } satisfies TelegramAdapterSecrets;
  });

  const buildSnapshot = Effect.fn("BotService.buildSnapshot")(function* () {
    const [
      profiles,
      channels,
      bindings,
      pendingPairings,
      pendingEscalations,
      recentDispatched,
      recentCollaborations,
      rooms,
    ] = yield* Effect.all([
      store.listProfiles(),
      store.listChannels(),
      store.listActiveBindings(),
      store.listPendingPairings(),
      store.listPendingEscalations(),
      store.listRecentDispatchedThreads(40),
      store.listRecentCollaborations(40),
      store.listRooms(),
    ]).pipe(Effect.mapError(toInternalBotError("Failed to load bot snapshot.")));

    // Merge recent collaborations with recent dispatched tasks so high-volume coding work
    // never evicts active or recent bot collaborations from the snapshot.
    const mergedDispatchedById = new Map<ThreadId, BotStore.StoredDispatchedThread>();
    for (const entry of recentDispatched) {
      mergedDispatchedById.set(entry.childThreadId, entry);
    }
    for (const entry of recentCollaborations) {
      mergedDispatchedById.set(entry.childThreadId, entry);
    }
    const dispatchedThreads = [...mergedDispatchedById.values()].toSorted((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );

    const bindingCounts = new Map<BotChannelId, number>();
    for (const b of bindings) {
      bindingCounts.set(b.channelId, (bindingCounts.get(b.channelId) ?? 0) + 1);
    }
    const statuses: Array<BotChannelStatus> = channels.map((ch) => {
      const current = channelStatuses.get(ch.id);
      return {
        channelId: ch.id,
        state: ch.enabled ? (current?.state ?? "connecting") : "disabled",
        lastConnectedAt: current?.lastConnectedAt ?? null,
        lastError: ch.enabled ? (current?.lastError ?? null) : null,
        activeBindingCount: bindingCounts.get(ch.id) ?? 0,
      };
    });

    return {
      profiles,
      channels,
      statuses,
      bindings: bindings.map(({ replyContext: _, ...publicBinding }) => publicBinding),
      pendingPairings,
      pendingEscalations: pendingEscalations.map(({ bindingId: _, prompt: __, ...pub }) => pub),
      dispatchedThreads: dispatchedThreads.map(
        ({ channelId: _, bindingId: __, remoteRunId: ___, ...pub }) => pub,
      ),
      rooms,
    } satisfies BotSnapshot;
  });

  const publishSnapshot = Effect.fn("BotService.publishSnapshot")(function* () {
    const snap = yield* buildSnapshot().pipe(Effect.orElseSucceed(() => null));
    if (snap !== null) {
      yield* PubSub.publish(pubsub, snap);
    }
  });

  const getAdapter = (channelId: BotChannelId): BotChannelAdapter | undefined =>
    runningChannels.get(channelId)?.adapter;

  let roomCoordinatorRef: ReturnType<typeof makeBotRoomCoordinator> | null = null;

  const bridge = makeBotExecutionBridge({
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
    onSnapshotChanged: publishSnapshot,
    ...(Option.isSome(eventSinkOpt) ? { eventSink: eventSinkOpt.value } : {}),
    ...(Option.isSome(peerForwardingOpt) ? { peerForwarding: peerForwardingOpt.value } : {}),
    ...(Option.isSome(peerLinksOpt) ? { peerLinks: peerLinksOpt.value } : {}),
    ...(localEnvInfo !== null
      ? {
          localEnvironmentId: localEnvInfo.environmentId,
          localEnvironmentLabel: localEnvInfo.label,
        }
      : {}),
    onRoomThreadSettled: (settled) =>
      roomCoordinatorRef
        ? roomCoordinatorRef.handleThreadSettled(settled)
        : Effect.succeed("ignored" as const),
  });

  const roomCoordinator = makeBotRoomCoordinator({
    store,
    workspace,
    launches,
    threads,
    projections,
    resolveBotToolOverrides: bridge.resolveBotToolOverrides,
    onSnapshotChanged: publishSnapshot,
  });
  roomCoordinatorRef = roomCoordinator;

  const router = makeBotRouter({
    store,
    scope,
    hooks: {
      getAdapter,
      onSnapshotChanged: publishSnapshot,
      executeTurn: bridge.executeTurn,
      onBeforeAutoRollover: bridge.captureSessionHighlightsIntoMemory,
      handleSlashCommand: bridge.handleSlashCommand,
      handleAction: bridge.handleAction,
    },
  });

  const stopChannel = Effect.fn("BotService.stopChannel")(function* (channelId: BotChannelId) {
    const running = runningChannels.get(channelId);
    if (!running) return;
    runningChannels.delete(channelId);
    yield* Fiber.interrupt(running.fiber).pipe(Effect.ignore);
    channelStatuses.set(channelId, {
      channelId,
      state: "disabled",
      lastConnectedAt: channelStatuses.get(channelId)?.lastConnectedAt ?? null,
      lastError: null,
      activeBindingCount: 0,
    });
  });

  const startChannel = Effect.fn("BotService.startChannel")(function* (channel: BotChannel) {
    yield* stopChannel(channel.id);
    if (!channel.enabled) return;

    if (channel.config.kind === "feishu") {
      const feishuSecrets = yield* readFeishuSecrets(channel.id);
      if (!feishuSecrets) {
        channelStatuses.set(channel.id, {
          channelId: channel.id,
          state: "error",
          lastConnectedAt: null,
          lastError: "缺少飞书 App Secret，请在配置中保存后重试。",
          activeBindingCount: 0,
        });
        yield* publishSnapshot();
        return;
      }
      const adapter = makeFeishuChannelAdapter({
        channelId: channel.id,
        config: channel.config,
        secrets: feishuSecrets,
        httpClient,
      });
      const onStatusChange = Effect.fn("BotService.onStatusChange")(function* (update: {
        readonly state: "connecting" | "connected" | "reconnecting" | "error";
        readonly lastError?: string | null;
      }) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        const prev = channelStatuses.get(channel.id);
        channelStatuses.set(channel.id, {
          channelId: channel.id,
          state: update.state,
          lastConnectedAt: update.state === "connected" ? nowIso : (prev?.lastConnectedAt ?? null),
          lastError: update.lastError ?? null,
          activeBindingCount: prev?.activeBindingCount ?? 0,
        });
        yield* publishSnapshot();
      });
      const fiber = yield* Effect.forkIn(scope)(
        adapter
          .start({
            onMessage: router.handleInboundMessage,
            onAction: router.handleInboundAction,
            onStatusChange,
          })
          .pipe(
            Effect.provideService(Scope.Scope, scope),
            Effect.catchCause((cause) =>
              Effect.logWarning("Bot channel fiber exited", { channelId: channel.id, cause }),
            ),
          ),
      );
      runningChannels.set(channel.id, { adapter, fiber });
    } else if (channel.config.kind === "telegram") {
      const telegramSecrets = yield* readTelegramSecrets(channel.id);
      if (!telegramSecrets) {
        channelStatuses.set(channel.id, {
          channelId: channel.id,
          state: "error",
          lastConnectedAt: null,
          lastError: "缺少 Telegram Bot Token，请在配置中保存后重试。",
          activeBindingCount: 0,
        });
        yield* publishSnapshot();
        return;
      }
      const adapter = makeTelegramChannelAdapter({
        channelId: channel.id,
        config: channel.config,
        secrets: telegramSecrets,
        httpClient,
      });
      const onStatusChange = Effect.fn("BotService.onTelegramStatusChange")(function* (update: {
        readonly state: "connecting" | "connected" | "reconnecting" | "error";
        readonly lastError?: string | null;
      }) {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        const prev = channelStatuses.get(channel.id);
        channelStatuses.set(channel.id, {
          channelId: channel.id,
          state: update.state,
          lastConnectedAt: update.state === "connected" ? nowIso : (prev?.lastConnectedAt ?? null),
          lastError: update.lastError ?? null,
          activeBindingCount: prev?.activeBindingCount ?? 0,
        });
        yield* publishSnapshot();
      });
      const fiber = yield* Effect.forkIn(scope)(
        adapter
          .start({
            onMessage: router.handleInboundMessage,
            onAction: router.handleInboundAction,
            onStatusChange,
          })
          .pipe(
            Effect.provideService(Scope.Scope, scope),
            Effect.catchCause((cause) =>
              Effect.logWarning("Telegram bot channel fiber exited", {
                channelId: channel.id,
                cause,
              }),
            ),
          ),
      );
      runningChannels.set(channel.id, { adapter, fiber });
    } else {
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      channelStatuses.set(channel.id, {
        channelId: channel.id,
        state: "connected",
        lastConnectedAt: nowIso,
        lastError: null,
        activeBindingCount: 0,
      });
      yield* publishSnapshot();
    }
  });

  // Start event listeners, channel adapters, and crash recovery once server activation completes.
  yield* forkParked(
    Effect.gen(function* () {
      yield* bridge.startEventListeners();
      const profiles = yield* store.listProfiles().pipe(Effect.orElseSucceed(() => []));
      for (const profile of profiles) {
        yield* workspace.pruneLegacyDispatchFiles(profile.id).pipe(Effect.ignore);
      }
      const channels = yield* store.listChannels().pipe(Effect.orElseSucceed(() => []));
      for (const ch of channels) {
        if (ch.enabled) {
          yield* startChannel(ch).pipe(Effect.ignore);
        }
      }
      yield* bridge.recoverStreamingDeliveries();
      yield* bridge.reconcileRunningDispatchedThreads();
      yield* publishSnapshot();
    }),
  );

  const subscribe = (): Stream.Stream<BotSnapshot, BotError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const initial = yield* buildSnapshot();
        const updates = Stream.fromPubSub(pubsub);
        return Stream.concat(Stream.make(initial), updates);
      }),
    );

  const upsertProfile = Effect.fn("BotService.upsertProfile")(function* (
    input: BotUpsertProfileInput,
  ) {
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const existingOpt = input.id
      ? yield* store
          .getProfile(input.id)
          .pipe(Effect.mapError(toInternalBotError("Failed to read bot profile.")))
      : Option.none<BotProfile>();
    const botId = input.id ?? BotId.make(`bot:${yield* randomUuidV4}`);
    const ws = yield* workspace
      .ensureWorkspace({
        botId,
        name: input.name,
        ...(Option.isSome(existingOpt)
          ? { existingProjectId: existingOpt.value.workspaceProjectId }
          : {}),
      })
      .pipe(Effect.mapError(toInternalBotError("Failed to prepare bot workspace.")));

    const profile: BotProfile = {
      id: botId,
      name: input.name,
      avatar:
        input.avatar ??
        (Option.isSome(existingOpt) ? existingOpt.value.avatar : DEFAULT_BOT_AVATAR),
      workspaceProjectId: ws.projectId,
      allowedProjectIds:
        input.allowedProjectIds ??
        (Option.isSome(existingOpt) ? existingOpt.value.allowedProjectIds : []),
      defaultModelSelection: input.defaultModelSelection,
      maxRuntimeMode: input.maxRuntimeMode,
      systemPromptPrefix:
        input.systemPromptPrefix === undefined
          ? Option.isSome(existingOpt)
            ? existingOpt.value.systemPromptPrefix
            : null
          : input.systemPromptPrefix,
      tools:
        input.tools ??
        (Option.isSome(existingOpt) ? existingOpt.value.tools : DEFAULT_BOT_TOOL_BINDING),
      dispatchPolicy:
        input.dispatchPolicy ??
        (Option.isSome(existingOpt)
          ? existingOpt.value.dispatchPolicy
          : DEFAULT_BOT_DISPATCH_POLICY),
      sessionPolicy:
        input.sessionPolicy ??
        (Option.isSome(existingOpt) ? existingOpt.value.sessionPolicy : DEFAULT_BOT_SESSION_POLICY),
      quotaPolicy:
        input.quotaPolicy ??
        (Option.isSome(existingOpt) ? existingOpt.value.quotaPolicy : DEFAULT_BOT_QUOTA_POLICY),
      enabled: input.enabled ?? (Option.isSome(existingOpt) ? existingOpt.value.enabled : true),
      createdAt: Option.isSome(existingOpt) ? existingOpt.value.createdAt : nowIso,
      updatedAt: nowIso,
    };

    const saved = yield* store
      .upsertProfile(profile)
      .pipe(Effect.mapError(toInternalBotError("Failed to save bot profile.")));

    // Pause scheduled tasks belonging to this bot workspace when the bot is disabled.
    if (
      Option.isSome(existingOpt) &&
      existingOpt.value.enabled &&
      !saved.enabled &&
      Option.isSome(scheduledTasksOpt)
    ) {
      const taskList = yield* scheduledTasksOpt.value
        .list()
        .pipe(Effect.orElseSucceed(() => ({ tasks: [] as const })));
      for (const task of taskList.tasks) {
        if (task.projectId === saved.workspaceProjectId && task.enabled) {
          yield* scheduledTasksOpt.value
            .setEnabled({ id: task.id, enabled: false })
            .pipe(Effect.ignore);
        }
      }
    }

    // Live-sync the Bot's existing main threads so changing model / effort / runtime mode in Settings takes effect immediately.
    const activeThreads = yield* projections
      .listActiveThreads(saved.workspaceProjectId)
      .pipe(Effect.orElseSucceed(() => [] as const));
    const bindings = yield* store
      .listActiveBindings()
      .pipe(Effect.orElseSucceed(() => [] as const));
    const syncThreadIds = new Set<string>();
    for (const t of activeThreads) syncThreadIds.add(t.id);
    for (const b of bindings) {
      if (b.botId === saved.id && b.overrideModelSelection === null) {
        syncThreadIds.add(b.threadId);
      }
    }
    for (const rawThreadId of syncThreadIds) {
      const threadId =
        activeThreads.find((t) => t.id === rawThreadId)?.id ??
        bindings.find((b) => b.threadId === rawThreadId)?.threadId;
      if (!threadId) continue;
      yield* orchestrator
        .dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`bot-sync-model:${yield* randomUuidV4}`),
          threadId,
          modelSelection: saved.defaultModelSelection,
        })
        .pipe(Effect.ignore);
      yield* orchestrator
        .dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(`bot-sync-mode:${yield* randomUuidV4}`),
          threadId,
          runtimeMode: saved.maxRuntimeMode,
        })
        .pipe(Effect.ignore);
      const toolOverrides = yield* bridge.resolveBotToolOverrides(saved, saved.workspaceProjectId);
      yield* orchestrator
        .dispatch({
          type: "thread.tool-overrides.set",
          commandId: CommandId.make(`bot-sync-tools:${yield* randomUuidV4}`),
          threadId,
          toolOverrides: toolOverrides ?? {},
        })
        .pipe(Effect.ignore);
    }

    yield* publishSnapshot();
    return { profile: saved };
  });

  const deleteProfile = Effect.fn("BotService.deleteProfile")(function* (
    input: BotDeleteProfileInput,
  ) {
    const existingProfileOpt = yield* store
      .getProfile(input.id)
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot profile.")));
    const channels = yield* store
      .listChannels()
      .pipe(Effect.mapError(toInternalBotError("Failed to list bot channels.")));
    for (const ch of channels) {
      if (ch.botId === input.id) {
        yield* stopChannel(ch.id);
        yield* secrets.remove(feishuSecretKey(ch.id)).pipe(Effect.ignore);
        yield* secrets.remove(telegramSecretKey(ch.id)).pipe(Effect.ignore);
        yield* secrets.remove(externalTokenHashKey(ch.id)).pipe(Effect.ignore);
      }
    }
    const deleted = yield* store
      .deleteProfile(input.id)
      .pipe(Effect.mapError(toInternalBotError("Failed to delete bot profile.")));
    if (deleted) {
      if (Option.isSome(existingProfileOpt) && Option.isSome(scheduledTasksOpt)) {
        const taskList = yield* scheduledTasksOpt.value
          .list()
          .pipe(Effect.orElseSucceed(() => ({ tasks: [] as const })));
        for (const task of taskList.tasks) {
          if (task.projectId === existingProfileOpt.value.workspaceProjectId) {
            yield* scheduledTasksOpt.value.delete({ id: task.id }).pipe(Effect.ignore);
          }
        }
      }
      const rooms = yield* store.listRooms().pipe(Effect.orElseSucceed(() => [] as const));
      const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
      for (const room of rooms) {
        if (!room.memberBotIds.includes(input.id)) continue;
        yield* orchestrator
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`bot-room-prune:${yield* randomUuidV4}`),
            threadId: botRoomThreadId(room.id, input.id),
          })
          .pipe(Effect.ignore);
        const remainingMembers = room.memberBotIds.filter((memberId) => memberId !== input.id);
        if (remainingMembers.length === 0) {
          yield* store.deleteRoom(room.id).pipe(Effect.ignore);
        } else {
          yield* store
            .upsertRoom({
              ...room,
              memberBotIds: remainingMembers,
              defaultBotId: room.defaultBotId === input.id ? null : room.defaultBotId,
              updatedAt: nowIso,
            })
            .pipe(Effect.ignore);
        }
      }
    }
    if (deleted && Option.isSome(existingProfileOpt)) {
      yield* projects
        .delete({
          commandId: CommandId.make(`bot-delete-ws:${yield* randomUuidV4}`),
          projectId: existingProfileOpt.value.workspaceProjectId,
          force: true,
        })
        .pipe(Effect.ignore);
      yield* fs.remove(workspace.workspacePath(input.id), { recursive: true }).pipe(Effect.ignore);
    }
    yield* publishSnapshot();
    return { deleted };
  });

  const upsertChannel = Effect.fn("BotService.upsertChannel")(function* (
    input: BotUpsertChannelInput,
  ) {
    const profileOpt = yield* store
      .getProfile(input.botId)
      .pipe(Effect.mapError(toInternalBotError("Failed to verify bot profile.")));
    if (Option.isNone(profileOpt)) {
      return yield* new BotError({ code: "not_found", message: `Bot ${input.botId} not found.` });
    }
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const existingOpt = input.id
      ? yield* store
          .getChannel(input.id)
          .pipe(Effect.mapError(toInternalBotError("Failed to read bot channel.")))
      : Option.none<BotChannel>();
    const channelId = input.id ?? BotChannelId.make(`ch:${yield* randomUuidV4}`);

    let normalizedConfig = input.config;
    if (normalizedConfig.kind === "feishu") {
      const existingSecrets = yield* readFeishuSecrets(channelId);
      const nextAppSecret = input.feishuSecrets?.appSecret ?? existingSecrets?.appSecret;
      const nextEncryptKey =
        input.feishuSecrets?.encryptKey === undefined
          ? (existingSecrets?.encryptKey ?? null)
          : input.feishuSecrets.encryptKey;
      const nextVerificationToken =
        input.feishuSecrets?.verificationToken === undefined
          ? (existingSecrets?.verificationToken ?? null)
          : input.feishuSecrets.verificationToken;

      if (nextAppSecret) {
        const encoded = new TextEncoder().encode(
          encodeJsonUnknown({
            appSecret: nextAppSecret,
            encryptKey: nextEncryptKey,
            verificationToken: nextVerificationToken,
          }),
        );
        yield* secrets
          .set(feishuSecretKey(channelId), encoded)
          .pipe(Effect.mapError(toInternalBotError("Failed to store Feishu secret.")));
      }

      normalizedConfig = {
        ...normalizedConfig,
        hasAppSecret: Boolean(nextAppSecret),
        hasEncryptKey: Boolean(nextEncryptKey && nextEncryptKey.trim().length > 0),
      } satisfies FeishuChannelConfig;
    } else if (normalizedConfig.kind === "telegram") {
      const existingSecrets = yield* readTelegramSecrets(channelId);
      const nextBotToken = input.telegramSecrets?.botToken ?? existingSecrets?.botToken;
      if (nextBotToken) {
        const encoded = new TextEncoder().encode(encodeJsonUnknown({ botToken: nextBotToken }));
        yield* secrets
          .set(telegramSecretKey(channelId), encoded)
          .pipe(Effect.mapError(toInternalBotError("Failed to store Telegram bot token.")));
      }
      normalizedConfig = {
        ...normalizedConfig,
        hasBotToken: Boolean(nextBotToken),
      } satisfies TelegramChannelConfig;
    }

    const channel: BotChannel = {
      id: channelId,
      botId: input.botId,
      kind: normalizedConfig.kind,
      name: input.name,
      enabled: input.enabled ?? (Option.isSome(existingOpt) ? existingOpt.value.enabled : true),
      config: normalizedConfig,
      webhookHookId: Option.isSome(existingOpt) ? existingOpt.value.webhookHookId : null,
      createdAt: Option.isSome(existingOpt) ? existingOpt.value.createdAt : nowIso,
      updatedAt: nowIso,
    };

    const saved = yield* store
      .upsertChannel(channel)
      .pipe(Effect.mapError(toInternalBotError("Failed to save bot channel.")));
    if (saved.enabled) {
      yield* startChannel(saved);
    } else {
      yield* stopChannel(saved.id);
    }
    yield* publishSnapshot();
    return { channel: saved };
  });

  const deleteChannel = Effect.fn("BotService.deleteChannel")(function* (
    input: BotDeleteChannelInput,
  ) {
    yield* stopChannel(input.id);
    yield* secrets.remove(feishuSecretKey(input.id)).pipe(Effect.ignore);
    yield* secrets.remove(telegramSecretKey(input.id)).pipe(Effect.ignore);
    yield* secrets.remove(externalTokenHashKey(input.id)).pipe(Effect.ignore);
    const deleted = yield* store
      .deleteChannel(input.id)
      .pipe(Effect.mapError(toInternalBotError("Failed to delete bot channel.")));
    yield* publishSnapshot();
    return { deleted };
  });

  const setChannelEnabled = Effect.fn("BotService.setChannelEnabled")(function* (
    input: BotSetChannelEnabledInput,
  ) {
    const existingOpt = yield* store
      .getChannel(input.id)
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot channel.")));
    if (Option.isNone(existingOpt)) {
      return yield* new BotError({ code: "not_found", message: `Channel ${input.id} not found.` });
    }
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const saved = yield* store
      .upsertChannel({ ...existingOpt.value, enabled: input.enabled, updatedAt: nowIso })
      .pipe(Effect.mapError(toInternalBotError("Failed to update channel state.")));
    if (saved.enabled) {
      yield* startChannel(saved);
    } else {
      yield* stopChannel(saved.id);
    }
    yield* publishSnapshot();
    return { channel: saved };
  });

  const testChannel = Effect.fn("BotService.testChannel")(function* (input: BotTestChannelInput) {
    const existingOpt = yield* store
      .getChannel(input.id)
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot channel.")));
    if (Option.isNone(existingOpt)) {
      return yield* new BotError({ code: "not_found", message: `Channel ${input.id} not found.` });
    }
    const channel = existingOpt.value;
    if (channel.config.kind === "feishu") {
      const feishuSecrets = yield* readFeishuSecrets(channel.id);
      if (!feishuSecrets) {
        return { ok: false, detail: "未配置飞书 App Secret。" };
      }
      const adapter = makeFeishuChannelAdapter({
        channelId: channel.id,
        config: channel.config,
        secrets: feishuSecrets,
        httpClient,
      });
      return yield* adapter.testConnection();
    }
    if (channel.config.kind === "telegram") {
      const telegramSecrets = yield* readTelegramSecrets(channel.id);
      if (!telegramSecrets) {
        return { ok: false, detail: "未配置 Telegram Bot Token。" };
      }
      const adapter = makeTelegramChannelAdapter({
        channelId: channel.id,
        config: channel.config,
        secrets: telegramSecrets,
        httpClient,
      });
      return yield* adapter.testConnection();
    }
    return { ok: true, detail: "外部调用渠道配置正常。" };
  });

  const resolvePairing = Effect.fn("BotService.resolvePairing")(function* (
    input: BotResolvePairingInput,
  ) {
    const pairingOpt = yield* store
      .getPairing(input.id)
      .pipe(Effect.mapError(toInternalBotError("Failed to read pairing request.")));
    if (Option.isNone(pairingOpt)) {
      return yield* new BotError({ code: "not_found", message: `Pairing ${input.id} not found.` });
    }
    const status = input.decision === "approve" ? "approved" : "rejected";
    const updatedOpt = yield* store
      .updatePairingStatus(input.id, status)
      .pipe(Effect.mapError(toInternalBotError("Failed to update pairing status.")));
    if (Option.isNone(updatedOpt)) {
      return yield* new BotError({ code: "not_found", message: `Pairing ${input.id} not found.` });
    }
    const pairing = updatedOpt.value;

    if (input.decision === "approve") {
      const chOpt = yield* store
        .getChannel(pairing.channelId)
        .pipe(Effect.mapError(toInternalBotError("Failed to load channel for pairing.")));
      if (
        Option.isSome(chOpt) &&
        (chOpt.value.config.kind === "feishu" || chOpt.value.config.kind === "telegram")
      ) {
        const cfg = chOpt.value.config;
        const nextConfig: FeishuChannelConfig | TelegramChannelConfig =
          pairing.targetKind === "chat"
            ? {
                ...cfg,
                allowedChatIds: cfg.allowedChatIds.includes(pairing.externalId)
                  ? cfg.allowedChatIds
                  : [...cfg.allowedChatIds, pairing.externalId],
              }
            : {
                ...cfg,
                allowedUserIds: cfg.allowedUserIds.includes(pairing.externalId)
                  ? cfg.allowedUserIds
                  : [...cfg.allowedUserIds, pairing.externalId],
              };
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* store
          .upsertChannel({ ...chOpt.value, config: nextConfig, updatedAt: nowIso })
          .pipe(Effect.mapError(toInternalBotError("Failed to add paired target to allowlist.")));
      }
    }
    yield* publishSnapshot();
    return { pairing };
  });

  const resolveEscalation = Effect.fn("BotService.resolveEscalation")(function* (
    input: BotResolveEscalationInput,
  ) {
    const updatedOpt = yield* bridge
      .resolveEscalation({ escalationId: input.id, decision: input.decision })
      .pipe(Effect.mapError(toInternalBotError("Failed to resolve escalation.")));
    if (Option.isNone(updatedOpt)) {
      return yield* new BotError({
        code: "not_found",
        message: `Escalation ${input.id} not found.`,
      });
    }
    const { bindingId: _, prompt: __, ...pub } = updatedOpt.value;
    return { escalation: pub };
  });

  const listDeliveries = Effect.fn("BotService.listDeliveries")(function* (
    input: BotListDeliveriesInput,
  ) {
    const deliveries = yield* store
      .listDeliveriesByChannel(input.channelId, input.limit ?? 20)
      .pipe(Effect.mapError(toInternalBotError("Failed to list bot deliveries.")));
    return { deliveries };
  });

  const unbindSession = Effect.fn("BotService.unbindSession")(function* (
    input: BotUnbindSessionInput,
  ) {
    const unbound = yield* store
      .archiveBinding(input.bindingId)
      .pipe(Effect.mapError(toInternalBotError("Failed to unbind bot session.")));
    yield* publishSnapshot();
    return { unbound };
  });

  const setMirroring = Effect.fn("BotService.setMirroring")(function* (
    input: BotSetMirroringInput,
  ) {
    const bindingOpt = yield* store
      .getBindingById(input.bindingId)
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot session binding.")));
    if (Option.isNone(bindingOpt)) {
      return yield* new BotError({
        code: "not_found",
        message: `Binding ${input.bindingId} not found.`,
      });
    }
    const saved = yield* store
      .upsertBinding({ ...bindingOpt.value, mirrorClientTurns: input.mirrorClientTurns })
      .pipe(Effect.mapError(toInternalBotError("Failed to update mirroring setting.")));
    yield* publishSnapshot();
    const { replyContext: _, ...pub } = saved;
    return { binding: pub };
  });

  const rotateExternalToken = Effect.fn("BotService.rotateExternalToken")(function* (
    input: BotRotateExternalTokenInput,
  ) {
    const channelOpt = yield* store
      .getChannel(input.channelId)
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot channel.")));
    if (Option.isNone(channelOpt) || channelOpt.value.config.kind !== "external_api") {
      return yield* new BotError({
        code: "not_found",
        message: `External API channel ${input.channelId} not found.`,
      });
    }
    const rawBytes = yield* random.randomBytes(24);
    const token = `t3bot_${Hex.encode(rawBytes)}`;
    const hash = yield* digest
      .digestHex(Digest.sha256, new TextEncoder().encode(token))
      .pipe(Effect.mapError(toInternalBotError("Failed to hash API token.")));
    yield* secrets
      .set(externalTokenHashKey(input.channelId), new TextEncoder().encode(hash))
      .pipe(Effect.mapError(toInternalBotError("Failed to persist API token hash.")));
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const saved = yield* store
      .upsertChannel({
        ...channelOpt.value,
        config: { ...channelOpt.value.config, tokenPrefix: `${token.slice(0, 12)}...` },
        updatedAt: nowIso,
      })
      .pipe(Effect.mapError(toInternalBotError("Failed to save rotated token prefix.")));
    yield* publishSnapshot();
    return { channel: saved, token };
  });

  const openMainThread = Effect.fn("BotService.openMainThread")(function* (
    input: BotOpenMainThreadInput,
  ) {
    const profileOpt = yield* store
      .getProfile(input.botId)
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot profile.")));
    if (Option.isNone(profileOpt)) {
      return yield* new BotError({ code: "not_found", message: `Bot ${input.botId} not found.` });
    }
    const profile = profileOpt.value;
    const ws = yield* workspace
      .ensureWorkspace({
        botId: profile.id,
        name: profile.name,
        existingProjectId: profile.workspaceProjectId,
      })
      .pipe(Effect.mapError(toInternalBotError("Failed to ensure bot workspace.")));

    const bindings = yield* store
      .listActiveBindings()
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot bindings.")));
    const existingDirect = bindings.find((b) => b.botId === profile.id && b.chatKind === "direct");
    const existing = existingDirect ?? bindings.find((b) => b.botId === profile.id);

    if (input.forceNew !== true) {
      if (existing) {
        const shell = yield* threads
          .getThreadShell(existing.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell !== null && shell.deletedAt === null) {
          return { threadId: existing.threadId, projectId: shell.projectId };
        }
      }

      const [existingWorkspaceThreads, collaborationChildIds] = yield* Effect.all([
        projections.listActiveThreads(ws.projectId).pipe(Effect.orElseSucceed(() => [] as const)),
        store
          .listCollaborationChildThreadIds(profile.id)
          .pipe(Effect.orElseSucceed(() => new Set<ThreadId>())),
      ]);
      const homeCandidates = existingWorkspaceThreads.filter(
        (candidate) =>
          !collaborationChildIds.has(candidate.id) &&
          !String(candidate.id).startsWith("bot-room:") &&
          !String(candidate.id).startsWith("bot-collab:"),
      );
      if (homeCandidates.length > 0) {
        let earliestHome: {
          readonly id: (typeof homeCandidates)[number]["id"];
          readonly createdAt: string;
        } | null = null;
        for (const candidate of homeCandidates) {
          const shell = yield* threads
            .getThreadShell(candidate.id)
            .pipe(Effect.orElseSucceed(() => null));
          if (!shell || shell.deletedAt !== null || shell.lineage.parentThreadId !== null) continue;
          const createdAt = DateTime.formatIso(shell.createdAt);
          if (earliestHome === null || createdAt < earliestHome.createdAt) {
            earliestHome = { id: candidate.id, createdAt };
          }
        }
        if (earliestHome !== null) {
          return { threadId: earliestHome.id, projectId: ws.projectId };
        }
      }
    }

    // forceNew === true opens an independent Side Chat in this bot's workspace without disturbing
    // any active IM Home Chat binding (IM /new rotates the IM binding instead).
    const toolOverrides = yield* bridge.resolveBotToolOverrides(profile, ws.projectId);
    const launched = yield* launches
      .launch({
        commandId: CommandId.make(`bot-main:${yield* randomUuidV4}`),
        projectId: ws.projectId,
        title: profile.name,
        titleRenamed: false,
        modelSelection: profile.defaultModelSelection,
        runtimeMode: profile.maxRuntimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        ...(toolOverrides !== undefined ? { toolOverrides } : {}),
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(Effect.mapError(toInternalBotError("Failed to open main bot thread.")));

    return { threadId: launched.threadId, projectId: ws.projectId };
  });

  const listBotsForMcp = Effect.fn("BotService.listBotsForMcp")(function* (input: {
    readonly callerThreadId?: ThreadId | undefined;
    readonly includeDisabled?: boolean | undefined;
  }) {
    const [profiles, channels] = yield* Effect.all([
      store.listProfiles(),
      store.listChannels(),
    ]).pipe(Effect.mapError(toInternalBotError("Failed to list bots.")));

    let currentBotId: BotId | null = null;
    if (input.callerThreadId !== undefined) {
      const binding = yield* store
        .getActiveBindingByThread(input.callerThreadId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(binding)) {
        currentBotId = binding.value.botId;
      } else {
        const shell = yield* threads
          .getThreadShell(input.callerThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell !== null) {
          currentBotId =
            profiles.find((profile) => profile.workspaceProjectId === shell.projectId)?.id ?? null;
        }
      }
    }

    const filtered = input.includeDisabled === true ? profiles : profiles.filter((p) => p.enabled);
    const bots: Array<BotMcpSummary> = [];
    for (const profile of filtered) {
      const roleSummary = yield* workspace.readRoleSummary(profile);
      const connectedChannels = channels.filter(
        (ch) => ch.botId === profile.id && channelStatuses.get(ch.id)?.state === "connected",
      ).length;
      bots.push({
        botId: profile.id,
        name: profile.name,
        enabled: profile.enabled,
        isSelf: profile.id === currentBotId,
        roleSummary,
        model: `${profile.defaultModelSelection.instanceId}/${profile.defaultModelSelection.model}`,
        maxRuntimeMode: profile.maxRuntimeMode,
        connectedChannels,
        workspaceProjectId: profile.workspaceProjectId,
      });
    }
    return { currentBotId, bots } satisfies BotMcpListResult;
  });

  const upsertRoom = Effect.fn("BotService.upsertRoom")(function* (input: BotUpsertRoomInput) {
    const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const existingOpt = input.id
      ? yield* store
          .getRoom(input.id)
          .pipe(Effect.mapError(toInternalBotError("Failed to load bot room.")))
      : Option.none<BotRoom>();
    const roomId = input.id ?? BotRoomId.make(`room:${yield* randomUuidV4}`);
    const uniqueMembers = [...new Set(input.memberBotIds)];
    if (uniqueMembers.length === 0) {
      return yield* new BotError({
        code: "validation",
        message: "Select at least one bot for this group room.",
      });
    }
    const defaultBotId =
      input.defaultBotId !== undefined
        ? input.defaultBotId !== null && uniqueMembers.includes(input.defaultBotId)
          ? input.defaultBotId
          : null
        : Option.isSome(existingOpt) &&
            existingOpt.value.defaultBotId !== null &&
            uniqueMembers.includes(existingOpt.value.defaultBotId)
          ? existingOpt.value.defaultBotId
          : (uniqueMembers[0] ?? null);
    const room: BotRoom = {
      id: roomId,
      name: input.name.trim(),
      memberBotIds: uniqueMembers,
      defaultBotId,
      groupSoul:
        input.groupSoul === undefined
          ? Option.isSome(existingOpt)
            ? existingOpt.value.groupSoul
            : null
          : input.groupSoul,
      maxRelayHops:
        input.maxRelayHops ?? (Option.isSome(existingOpt) ? existingOpt.value.maxRelayHops : 2),
      createdAt: Option.isSome(existingOpt) ? existingOpt.value.createdAt : nowIso,
      updatedAt: nowIso,
    };
    const saved = yield* store
      .upsertRoom(room)
      .pipe(Effect.mapError(toInternalBotError("Failed to save bot room.")));
    yield* publishSnapshot();
    return { room: saved } satisfies BotUpsertRoomResult;
  });

  const deleteRoom = Effect.fn("BotService.deleteRoom")(function* (input: BotDeleteRoomInput) {
    const existingRoomOpt = yield* store
      .getRoom(input.id)
      .pipe(Effect.orElseSucceed(() => Option.none<BotRoom>()));
    const trackedThreadIds = yield* store
      .listRoomDispatchedThreadIds(input.id)
      .pipe(Effect.orElseSucceed(() => [] as const));
    const threadIdsToClean = new Set<ThreadId>(trackedThreadIds);
    if (Option.isSome(existingRoomOpt)) {
      for (const memberBotId of existingRoomOpt.value.memberBotIds) {
        threadIdsToClean.add(botRoomThreadId(input.id, memberBotId));
      }
    }
    const deleted = yield* store
      .deleteRoom(input.id)
      .pipe(Effect.mapError(toInternalBotError("Failed to delete bot room.")));
    if (deleted) {
      for (const roomThreadId of threadIdsToClean) {
        yield* orchestrator
          .dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`bot-room-delete:${yield* randomUuidV4}`),
            threadId: roomThreadId,
          })
          .pipe(Effect.ignore);
      }
    }
    yield* publishSnapshot();
    return { deleted } satisfies BotDeleteRoomResult;
  });

  const listRoomMessages = Effect.fn("BotService.listRoomMessages")(function* (
    input: BotListRoomMessagesInput,
  ) {
    const rawMessages = yield* store
      .listRoomMessages(input.roomId, input.limit ?? 80)
      .pipe(Effect.mapError(toInternalBotError("Failed to load bot room messages.")));
    const messages = rawMessages.some((m) => m.status === "running")
      ? yield* roomCoordinator.reconcileRoomMessages(rawMessages)
      : rawMessages;
    return { messages } satisfies BotListRoomMessagesResult;
  });

  const sendRoomMessage = Effect.fn("BotService.sendRoomMessage")(function* (
    input: BotSendRoomMessageInput,
  ) {
    return yield* roomCoordinator.sendUserMessage(input);
  });

  const mapWorkspaceError = (error: BotWorkspaceService.BotWorkspaceError): BotError =>
    new BotError({
      code:
        error.code === "conflict"
          ? "conflict"
          : error.code === "validation"
            ? "validation"
            : "internal",
      message: error.message,
    });

  const requireProfile = Effect.fnUntraced(function* (botId: BotId) {
    const opt = yield* store
      .getProfile(botId)
      .pipe(Effect.mapError(toInternalBotError("Failed to read bot profile.")));
    if (Option.isNone(opt)) {
      return yield* new BotError({ code: "not_found", message: `Bot ${botId} not found.` });
    }
    return opt.value;
  });

  const listWorkspaceFiles = Effect.fn("BotService.listWorkspaceFiles")(function* (
    input: BotListWorkspaceFilesInput,
  ) {
    const profile = yield* requireProfile(input.botId);
    const files = yield* workspace
      .listWorkspaceFiles(profile.id)
      .pipe(Effect.mapError(mapWorkspaceError));
    return { files } satisfies BotListWorkspaceFilesResult;
  });

  const readWorkspaceFile = Effect.fn("BotService.readWorkspaceFile")(function* (
    input: BotReadWorkspaceFileInput,
  ) {
    const profile = yield* requireProfile(input.botId);
    const file = yield* workspace
      .readWorkspaceFile(profile.id, input.relativePath)
      .pipe(Effect.mapError(mapWorkspaceError));
    return { file } satisfies BotReadWorkspaceFileResult;
  });

  const writeWorkspaceFile = Effect.fn("BotService.writeWorkspaceFile")(function* (
    input: BotWriteWorkspaceFileInput,
  ) {
    const profile = yield* requireProfile(input.botId);
    const file = yield* workspace
      .writeWorkspaceFile({
        botId: profile.id,
        relativePath: input.relativePath,
        content: input.content,
        expectedSha256: input.expectedSha256,
      })
      .pipe(Effect.mapError(mapWorkspaceError));
    return { file } satisfies BotWriteWorkspaceFileResult;
  });

  const deleteWorkspaceFile = Effect.fn("BotService.deleteWorkspaceFile")(function* (
    input: BotDeleteWorkspaceFileInput,
  ) {
    const profile = yield* requireProfile(input.botId);
    const deleted = yield* workspace
      .deleteWorkspaceFile(profile.id, input.relativePath)
      .pipe(Effect.mapError(mapWorkspaceError));
    return { deleted } satisfies BotDeleteWorkspaceFileResult;
  });

  const resolveBotForThread = Effect.fn("BotService.resolveBotForThread")(function* (
    threadId: ThreadId,
  ) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (!shell) return null;
    const profiles = yield* store
      .listProfiles()
      .pipe(Effect.mapError(toInternalBotError("Failed to list bot profiles.")));
    const byProject = profiles.find((p) => p.workspaceProjectId === shell.projectId);
    if (byProject) return byProject;
    const binding = yield* store
      .getActiveBindingByThread(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(binding)) {
      return profiles.find((p) => p.id === binding.value.botId) ?? null;
    }
    return null;
  });

  const BOT_FACTORY_HOURLY_LIMIT = 3;
  const BOT_FACTORY_DAILY_LIMIT = 10;
  const BOT_FLEET_LIMIT = 32;

  const createBotFromFactory = Effect.fn("BotService.createBotFromFactory")(function* (input: {
    readonly callerThreadId: ThreadId;
    readonly callerRuntimeMode: RuntimeMode;
    readonly name: string;
    readonly rolePrompt: string;
    readonly modelSelection?: ModelSelection | undefined;
    readonly maxRuntimeMode?: RuntimeMode | undefined;
  }) {
    const profiles = yield* store
      .listProfiles()
      .pipe(Effect.mapError(toInternalBotError("Failed to list bot profiles.")));
    if (profiles.length >= BOT_FLEET_LIMIT) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `Bot limit reached (${BOT_FLEET_LIMIT}). Delete an unused bot first.`,
      });
    }

    const now = yield* DateTime.now;
    const hourAgoIso = DateTime.formatIso(DateTime.subtract(now, { hours: 1 }));
    const dayAgoIso = DateTime.formatIso(DateTime.subtract(now, { hours: 24 }));
    const [hourlyCount, dailyCount] = yield* Effect.all([
      store.countFactoryCreationsSince({
        callerThreadId: input.callerThreadId,
        sinceIso: hourAgoIso,
      }),
      store.countFactoryCreationsSince({
        callerThreadId: input.callerThreadId,
        sinceIso: dayAgoIso,
      }),
    ]).pipe(Effect.mapError(toInternalBotError("Failed to check bot creation quota.")));
    if (hourlyCount >= BOT_FACTORY_HOURLY_LIMIT) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `This thread reached the hourly bot creation limit (${BOT_FACTORY_HOURLY_LIMIT}/hour).`,
      });
    }
    if (dailyCount >= BOT_FACTORY_DAILY_LIMIT) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: `This thread reached the daily bot creation limit (${BOT_FACTORY_DAILY_LIMIT}/day).`,
      });
    }

    const requestedMode = input.maxRuntimeMode ?? input.callerRuntimeMode;
    if (isRuntimeModeAbove(requestedMode, input.callerRuntimeMode)) {
      return yield* new BotError({
        code: "blocked_by_policy",
        message: "A newly created bot cannot exceed the calling thread's runtime mode.",
      });
    }

    let resolvedModel = input.modelSelection;
    if (!resolvedModel) {
      const callerShell = yield* threads
        .getThreadShell(input.callerThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (callerShell?.modelSelection) {
        resolvedModel = callerShell.modelSelection;
      } else {
        const allProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
        const firstReady =
          allProviders.find((p) => p.enabled && p.instanceId !== "devReplay" && p.models[0]) ??
          allProviders.find((p) => p.enabled && p.models[0]);
        if (firstReady?.models[0]) {
          resolvedModel = {
            instanceId: firstReady.instanceId,
            model: firstReady.models[0].slug,
          };
        }
      }
    }
    if (!resolvedModel) {
      return yield* new BotError({
        code: "validation",
        message: "No model available for the new bot; specify modelSelection explicitly.",
      });
    }

    const { profile } = yield* upsertProfile({
      name: input.name,
      defaultModelSelection: resolvedModel,
      maxRuntimeMode: requestedMode,
      systemPromptPrefix: input.rolePrompt,
      enabled: true,
    });

    const opened = yield* openMainThread({ botId: profile.id });
    yield* store
      .recordFactoryCreation({
        botId: profile.id,
        callerThreadId: input.callerThreadId,
        createdAt: IsoDateTime.make(DateTime.formatIso(now)),
      })
      .pipe(Effect.ignore);
    return { profile, mainThreadId: opened.threadId };
  });

  const updateBotFromFactory = Effect.fn("BotService.updateBotFromFactory")(function* (input: {
    readonly botId: BotId;
    readonly name?: string | undefined;
    readonly systemPromptPrefix?: string | null | undefined;
    readonly enabled?: boolean | undefined;
  }) {
    const existing = yield* requireProfile(input.botId);
    // Factory updates intentionally preserve maxRuntimeMode and dispatch/quota ceilings (no self-escalation).
    return yield* upsertProfile({
      id: existing.id,
      name: input.name ?? existing.name,
      avatar: existing.avatar,
      allowedProjectIds: [...existing.allowedProjectIds],
      defaultModelSelection: existing.defaultModelSelection,
      maxRuntimeMode: existing.maxRuntimeMode,
      systemPromptPrefix:
        input.systemPromptPrefix === undefined
          ? existing.systemPromptPrefix
          : input.systemPromptPrefix,
      tools: existing.tools,
      dispatchPolicy: existing.dispatchPolicy,
      sessionPolicy: existing.sessionPolicy,
      quotaPolicy: existing.quotaPolicy,
      enabled: input.enabled ?? existing.enabled,
    });
  });

  const getDispatchedThread = Effect.fn("BotService.getDispatchedThread")(function* (
    childThreadId: ThreadId,
  ) {
    return yield* store
      .getDispatchedThread(childThreadId)
      .pipe(Effect.mapError(toInternalBotError("Failed to read dispatched thread.")));
  });

  const inspectCallerCollaborationContext = Effect.fn(
    "BotService.inspectCallerCollaborationContext",
  )(function* (input: {
    readonly callerThreadId: ThreadId;
    readonly localEnvironmentId?: EnvironmentId | undefined;
  }) {
    const ctx = yield* bridge.inspectCallerCollaborationContext(input);
    return {
      callerBot: ctx.callerBot,
      callerBinding: ctx.callerBinding,
      callerName: ctx.callerName,
      callerHopDepth: ctx.callerHopDepth,
      ancestorBotKeys: ctx.ancestorBotKeys,
      originTrust: ctx.originTrust,
    };
  });

  const recordRemoteBotCollaboration = Effect.fn("BotService.recordRemoteBotCollaboration")(
    function* (input: {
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
      return yield* bridge.recordRemoteBotCollaboration(input);
    },
  );

  const recordRemoteDispatchedTask = Effect.fn("BotService.recordRemoteDispatchedTask")(
    function* (input: {
      readonly childThreadId: ThreadId;
      readonly callerThreadId: ThreadId;
      readonly targetProjectId: ProjectId;
      readonly targetEnvironmentId: EnvironmentId;
      readonly targetEnvironmentLabel?: string | null;
      readonly title?: string | null;
      readonly remoteRunId?: RunId | null;
    }) {
      return yield* bridge.recordRemoteDispatchedTask(input);
    },
  );

  const resumeRemoteDispatchedTask = Effect.fn("BotService.resumeRemoteDispatchedTask")(
    function* (input: {
      readonly childThreadId: ThreadId;
      readonly targetEnvironmentId: EnvironmentId;
      readonly remoteRunId?: RunId | null;
    }) {
      return yield* bridge.resumeRemoteDispatchedTask(input);
    },
  );

  const askBot = Effect.fn("BotService.askBot")(function* (input: {
    readonly callerThreadId: ThreadId;
    readonly callerRuntimeMode: RuntimeMode;
    readonly localEnvironmentId?: EnvironmentId | undefined;
    readonly targetBot: string;
    readonly kind: BotCollaborationKind;
    readonly message: string;
    readonly title?: string | undefined;
    readonly followUpThreadId?: ThreadId | undefined;
    readonly linkForThread: (threadId: ThreadId, title?: string) => string;
  }) {
    return yield* bridge.askBot(input);
  });

  const askBotFromPeer = Effect.fn("BotService.askBotFromPeer")(function* (input: {
    readonly input: BotMcpPeerAskInput;
    readonly callerRuntimeMode: RuntimeMode;
    readonly localEnvironmentId: EnvironmentId;
    readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
    readonly linkForThread: (threadId: ThreadId, title?: string) => string;
  }) {
    return yield* bridge.askBotFromPeer(input);
  });

  return BotService.of({
    subscribe,
    snapshot: buildSnapshot,
    upsertProfile,
    deleteProfile,
    upsertChannel,
    deleteChannel,
    setChannelEnabled,
    testChannel,
    resolvePairing,
    resolveEscalation,
    listDeliveries,
    unbindSession,
    setMirroring,
    rotateExternalToken,
    openMainThread,
    upsertRoom,
    deleteRoom,
    listRoomMessages,
    sendRoomMessage,
    listWorkspaceFiles,
    readWorkspaceFile,
    writeWorkspaceFile,
    deleteWorkspaceFile,
    resolveBotForThread,
    createBotFromFactory,
    updateBotFromFactory,
    listBotsForMcp,
    getDispatchedThread,
    inspectCallerCollaborationContext,
    recordRemoteBotCollaboration,
    recordRemoteDispatchedTask,
    resumeRemoteDispatchedTask,
    askBot,
    askBotFromPeer,
  });
});

export const layer = Layer.effect(BotService, make).pipe(
  Layer.provide(Layer.merge(BotStore.layer, BotWorkspaceService.layer)),
);

const disabledError = new BotError({
  code: "blocked_by_policy",
  message: "Bot service is disabled in this runtime.",
});

const emptySnapshot: BotSnapshot = {
  profiles: [],
  channels: [],
  statuses: [],
  bindings: [],
  pendingPairings: [],
  pendingEscalations: [],
  dispatchedThreads: [],
  rooms: [],
};

const disabledFail = Effect.fnUntraced(function* () {
  return yield* disabledError;
});
const disabledSnapshot = Effect.fnUntraced(function* () {
  return yield* Effect.succeed(emptySnapshot);
});
const disabledListBotsForMcp = Effect.fnUntraced(function* () {
  return yield* Effect.succeed({ currentBotId: null, bots: [] });
});
const disabledGetDispatchedThread = Effect.fnUntraced(function* () {
  return yield* Effect.succeedNone;
});

export const layerDisabled = Layer.succeed(BotService)(
  BotService.of({
    subscribe: () => Stream.make(emptySnapshot),
    snapshot: disabledSnapshot,
    upsertProfile: disabledFail,
    deleteProfile: disabledFail,
    upsertChannel: disabledFail,
    deleteChannel: disabledFail,
    setChannelEnabled: disabledFail,
    testChannel: disabledFail,
    resolvePairing: disabledFail,
    resolveEscalation: disabledFail,
    listDeliveries: disabledFail,
    unbindSession: disabledFail,
    setMirroring: disabledFail,
    rotateExternalToken: disabledFail,
    openMainThread: disabledFail,
    upsertRoom: disabledFail,
    deleteRoom: disabledFail,
    listRoomMessages: disabledFail,
    sendRoomMessage: disabledFail,
    listWorkspaceFiles: disabledFail,
    readWorkspaceFile: disabledFail,
    writeWorkspaceFile: disabledFail,
    deleteWorkspaceFile: disabledFail,
    resolveBotForThread: Effect.fnUntraced(function* () {
      return yield* Effect.succeed(null);
    }),
    createBotFromFactory: disabledFail,
    updateBotFromFactory: disabledFail,
    listBotsForMcp: disabledListBotsForMcp,
    getDispatchedThread: disabledGetDispatchedThread,
    inspectCallerCollaborationContext: disabledFail,
    recordRemoteBotCollaboration: disabledFail,
    recordRemoteDispatchedTask: Effect.fnUntraced(function* () {
      return yield* Effect.succeed(false);
    }),
    resumeRemoteDispatchedTask: Effect.fnUntraced(function* () {
      return yield* Effect.succeed(false);
    }),
    askBot: disabledFail,
    askBotFromPeer: disabledFail,
  }),
);

export type { BotBindingId };
