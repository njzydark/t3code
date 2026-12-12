import {
  BotAvatar,
  BotBindingId,
  BotChannel,
  BotChannelConfig,
  BotChannelId,
  BotChannelKind,
  BotChatKind,
  type BotCollaborationKind,
  BotDeliveryCardStatus,
  BotDeliveryId,
  BotDeliveryOutcome,
  BotDeliveryRecord,
  BotDispatchPolicy,
  BotEscalationId,
  BotEscalationRequest,
  BotEscalationStatus,
  BotId,
  BotPairingId,
  BotPairingRequest,
  BotPairingStatus,
  BotProfile,
  BotQuotaPolicy,
  BotRoom,
  BotRoomId,
  BotRoomMessage,
  BotRoomMessageId,
  BotRoomMessageSenderKind,
  BotRoomMessageStatus,
  BotSessionBinding,
  BotSessionPolicy,
  type BotSnapshot,
  BotToolBinding,
  DEFAULT_BOT_DISPATCH_POLICY,
  EnvironmentId,
  IsoDateTime,
  ModelSelection,
  ProjectId,
  RunId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

export class BotStoreError extends Schema.TaggedError<BotStoreError>()("BotStoreError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Bot store ${this.operation} failed.`;
  }
}

export interface StoredBotSessionBinding extends BotSessionBinding {
  readonly replyContext: Readonly<Record<string, string>> | null;
}

export interface StoredDispatchedThread {
  readonly childThreadId: ThreadId;
  readonly botId: BotId | null;
  readonly channelId: BotChannelId | null;
  readonly bindingId: BotBindingId | null;
  readonly rootThreadId: ThreadId;
  readonly targetProjectId: ProjectId;
  readonly targetEnvironmentId: EnvironmentId | null;
  readonly targetEnvironmentLabel: string | null;
  readonly title: string | null;
  readonly worktreePath: string | null;
  readonly kind: "coding" | "bot_collaboration";
  readonly targetBotId: BotId | null;
  readonly targetBotName: string | null;
  readonly callerName: string | null;
  readonly callerBotId: BotId | null;
  readonly callerEnvironmentId: EnvironmentId | null;
  readonly callerEnvironmentLabel: string | null;
  readonly collaborationKind: BotCollaborationKind | null;
  readonly awaitingInput: boolean;
  readonly remoteRunId: RunId | null;
  readonly hopDepth: number;
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
}

export type StoredDispatchedThreadInput = Omit<
  StoredDispatchedThread,
  | "targetBotName"
  | "callerName"
  | "callerBotId"
  | "callerEnvironmentId"
  | "callerEnvironmentLabel"
  | "collaborationKind"
  | "awaitingInput"
  | "remoteRunId"
> & {
  readonly targetBotName?: string | null;
  readonly callerName?: string | null;
  readonly callerBotId?: BotId | null;
  readonly callerEnvironmentId?: EnvironmentId | null;
  readonly callerEnvironmentLabel?: string | null;
  readonly collaborationKind?: BotCollaborationKind | null;
  readonly awaitingInput?: boolean;
  readonly remoteRunId?: RunId | null;
};

export interface StoredEscalation extends BotEscalationRequest {
  readonly bindingId: BotBindingId;
  readonly prompt: string;
}

interface ProfileRow {
  readonly id: string;
  readonly name: string;
  readonly avatar_json: string;
  readonly workspace_project_id: string;
  readonly allowed_project_ids_json: string;
  readonly default_model_selection_json: string;
  readonly max_runtime_mode: string;
  readonly system_prompt_prefix: string | null;
  readonly tools_json: string;
  readonly session_policy_json: string;
  readonly quota_policy_json: string;
  readonly enabled: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ChannelRow {
  readonly id: string;
  readonly bot_id: string;
  readonly kind: string;
  readonly name: string;
  readonly enabled: number;
  readonly config_json: string;
  readonly webhook_hook_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BindingRow {
  readonly id: string;
  readonly bot_id: string;
  readonly channel_id: string;
  readonly conversation_key: string;
  readonly thread_id: string;
  readonly chat_kind: string;
  readonly display_label: string | null;
  readonly override_project_id: string | null;
  readonly override_environment_id: string | null;
  readonly override_model_json: string | null;
  readonly override_runtime_mode: string | null;
  readonly reply_context_json: string | null;
  readonly mirror_client_turns: number;
  readonly turn_count: number;
  readonly last_active_at: string;
  readonly archived_at: string | null;
}

interface DeliveryRow {
  readonly id: string;
  readonly channel_id: string;
  readonly event_id: string | null;
  readonly message_id: string | null;
  readonly conversation_key: string | null;
  readonly sender_label: string | null;
  readonly thread_id: string | null;
  readonly run_id: string | null;
  readonly reply_message_id: string | null;
  readonly card_status: string;
  readonly outcome: string;
  readonly error_code: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PairingRow {
  readonly id: string;
  readonly channel_id: string;
  readonly code: string;
  readonly target_kind: string;
  readonly external_id: string;
  readonly display_name: string | null;
  readonly status: string;
  readonly created_at: string;
  readonly expires_at: string;
}

interface DispatchedRow {
  readonly child_thread_id: string;
  readonly bot_id: string | null;
  readonly channel_id: string | null;
  readonly binding_id: string | null;
  readonly root_thread_id: string;
  readonly target_project_id: string;
  readonly target_environment_id: string | null;
  readonly target_environment_label: string | null;
  readonly title: string | null;
  readonly worktree_path: string | null;
  readonly kind: string | null;
  readonly target_bot_id: string | null;
  readonly target_bot_name?: string | null;
  readonly caller_name?: string | null;
  readonly caller_bot_id?: string | null;
  readonly caller_environment_id?: string | null;
  readonly caller_environment_label?: string | null;
  readonly collaboration_kind?: string | null;
  readonly awaiting_input?: number | null;
  readonly remote_run_id?: string | null;
  readonly hop_depth: number | null;
  readonly status: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface EscalationRow {
  readonly id: string;
  readonly bot_id: string;
  readonly channel_id: string;
  readonly binding_id: string;
  readonly root_thread_id: string;
  readonly target_project_id: string;
  readonly target_environment_id: string | null;
  readonly requested_runtime_mode: string;
  readonly summary: string;
  readonly prompt: string;
  readonly status: string;
  readonly launched_thread_id: string | null;
  readonly created_at: string;
  readonly expires_at: string;
}

interface RoomRow {
  readonly id: string;
  readonly name: string;
  readonly member_bot_ids_json: string;
  readonly default_bot_id: string | null;
  readonly group_soul: string | null;
  readonly max_relay_hops: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface RoomMessageRow {
  readonly id: string;
  readonly room_id: string;
  readonly sender_kind: string;
  readonly sender_bot_id: string | null;
  readonly sender_label: string;
  readonly text: string;
  readonly dispatched_thread_id: string | null;
  readonly status: string;
  readonly hop_depth?: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const decodeAvatar = Schema.decodeUnknownSync(BotAvatar);
const decodeAllowedProjects = Schema.decodeUnknownSync(Schema.Array(ProjectId));
const decodeModelSelection = Schema.decodeUnknownSync(ModelSelection);
const decodeRuntimeMode = Schema.decodeUnknownSync(RuntimeMode);
const decodeTools = Schema.decodeUnknownSync(BotToolBinding);
const decodeDispatchPolicy = Schema.decodeUnknownSync(BotDispatchPolicy);
const decodeSessionPolicy = Schema.decodeUnknownSync(BotSessionPolicy);
const decodeQuotaPolicy = Schema.decodeUnknownSync(BotQuotaPolicy);
const decodeChannelConfig = Schema.decodeUnknownSync(BotChannelConfig);
const decodeChannelKind = Schema.decodeUnknownSync(BotChannelKind);
const decodeChatKind = Schema.decodeUnknownSync(BotChatKind);
const decodeCardStatus = Schema.decodeUnknownSync(BotDeliveryCardStatus);
const decodeOutcome = Schema.decodeUnknownSync(BotDeliveryOutcome);
const decodePairingStatus = Schema.decodeUnknownSync(BotPairingStatus);
const decodeEscalationStatus = Schema.decodeUnknownSync(BotEscalationStatus);
const decodeRoomMemberBotIds = Schema.decodeUnknownSync(Schema.Array(BotId));
const decodeRoomSenderKind = Schema.decodeUnknownSync(BotRoomMessageSenderKind);
const decodeRoomMessageStatus = Schema.decodeUnknownSync(BotRoomMessageStatus);

const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const parseJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

const toProfile = (row: ProfileRow): BotProfile => {
  const rawSession = parseJson(row.session_policy_json);
  const rawDispatch =
    typeof rawSession === "object" && rawSession !== null && "_dispatchPolicy" in rawSession
      ? (rawSession as { readonly _dispatchPolicy?: unknown })._dispatchPolicy
      : undefined;
  return {
    id: BotId.make(row.id),
    name: row.name,
    avatar: decodeAvatar(parseJson(row.avatar_json)),
    workspaceProjectId: ProjectId.make(row.workspace_project_id),
    allowedProjectIds: decodeAllowedProjects(parseJson(row.allowed_project_ids_json)),
    defaultModelSelection: decodeModelSelection(parseJson(row.default_model_selection_json)),
    maxRuntimeMode: decodeRuntimeMode(row.max_runtime_mode),
    systemPromptPrefix: row.system_prompt_prefix,
    tools: decodeTools(parseJson(row.tools_json)),
    dispatchPolicy:
      rawDispatch === undefined ? DEFAULT_BOT_DISPATCH_POLICY : decodeDispatchPolicy(rawDispatch),
    sessionPolicy: decodeSessionPolicy(rawSession),
    quotaPolicy: decodeQuotaPolicy(parseJson(row.quota_policy_json)),
    enabled: row.enabled === 1,
    createdAt: IsoDateTime.make(row.created_at),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
};

const toChannel = (row: ChannelRow): BotChannel => ({
  id: BotChannelId.make(row.id),
  botId: BotId.make(row.bot_id),
  kind: decodeChannelKind(row.kind),
  name: row.name,
  enabled: row.enabled === 1,
  config: decodeChannelConfig(parseJson(row.config_json)),
  webhookHookId: row.webhook_hook_id,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const toBinding = (row: BindingRow): StoredBotSessionBinding => ({
  id: BotBindingId.make(row.id),
  botId: BotId.make(row.bot_id),
  channelId: BotChannelId.make(row.channel_id),
  conversationKey: row.conversation_key,
  threadId: ThreadId.make(row.thread_id),
  chatKind: decodeChatKind(row.chat_kind),
  displayLabel: row.display_label,
  overrideProjectId:
    row.override_project_id === null ? null : ProjectId.make(row.override_project_id),
  overrideEnvironmentId:
    row.override_environment_id === null ? null : EnvironmentId.make(row.override_environment_id),
  overrideModelSelection:
    row.override_model_json === null
      ? null
      : decodeModelSelection(parseJson(row.override_model_json)),
  overrideRuntimeMode:
    row.override_runtime_mode === null ? null : decodeRuntimeMode(row.override_runtime_mode),
  replyContext:
    row.reply_context_json === null
      ? null
      : (parseJson(row.reply_context_json) as Readonly<Record<string, string>>),
  mirrorClientTurns: row.mirror_client_turns === 1,
  turnCount: row.turn_count,
  lastActiveAt: IsoDateTime.make(row.last_active_at),
  archivedAt: row.archived_at === null ? null : IsoDateTime.make(row.archived_at),
});

const toDelivery = (row: DeliveryRow): BotDeliveryRecord => ({
  id: BotDeliveryId.make(row.id),
  channelId: BotChannelId.make(row.channel_id),
  eventId: row.event_id,
  messageId: row.message_id,
  conversationKey: row.conversation_key,
  senderLabel: row.sender_label,
  threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
  runId: row.run_id === null ? null : RunId.make(row.run_id),
  replyMessageId: row.reply_message_id,
  cardStatus: decodeCardStatus(row.card_status),
  outcome: decodeOutcome(row.outcome),
  errorCode: row.error_code,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const toPairing = (row: PairingRow): BotPairingRequest => ({
  id: BotPairingId.make(row.id),
  channelId: BotChannelId.make(row.channel_id),
  code: row.code,
  targetKind: row.target_kind === "chat" ? "chat" : "user",
  externalId: row.external_id,
  displayName: row.display_name,
  status: decodePairingStatus(row.status),
  createdAt: IsoDateTime.make(row.created_at),
  expiresAt: IsoDateTime.make(row.expires_at),
});

const toRoom = (row: RoomRow): BotRoom => ({
  id: BotRoomId.make(row.id),
  name: row.name,
  memberBotIds: decodeRoomMemberBotIds(parseJson(row.member_bot_ids_json)),
  defaultBotId: row.default_bot_id === null ? null : BotId.make(row.default_bot_id),
  groupSoul: row.group_soul,
  maxRelayHops: typeof row.max_relay_hops === "number" ? row.max_relay_hops : 3,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const toRoomMessage = (row: RoomMessageRow): BotRoomMessage => ({
  id: BotRoomMessageId.make(row.id),
  roomId: BotRoomId.make(row.room_id),
  senderKind: decodeRoomSenderKind(row.sender_kind),
  senderBotId: row.sender_bot_id === null ? null : BotId.make(row.sender_bot_id),
  senderLabel: row.sender_label,
  text: row.text,
  dispatchedThreadId:
    row.dispatched_thread_id === null ? null : ThreadId.make(row.dispatched_thread_id),
  status: decodeRoomMessageStatus(row.status),
  hopDepth: typeof row.hop_depth === "number" && row.hop_depth >= 0 ? row.hop_depth : 0,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const toDispatched = (row: DispatchedRow): StoredDispatchedThread => ({
  childThreadId: ThreadId.make(row.child_thread_id),
  botId: row.bot_id === null ? null : BotId.make(row.bot_id),
  channelId: row.channel_id === null ? null : BotChannelId.make(row.channel_id),
  bindingId: row.binding_id === null ? null : BotBindingId.make(row.binding_id),
  rootThreadId: ThreadId.make(row.root_thread_id),
  targetProjectId: ProjectId.make(row.target_project_id),
  targetEnvironmentId:
    row.target_environment_id === null ? null : EnvironmentId.make(row.target_environment_id),
  targetEnvironmentLabel: row.target_environment_label ?? null,
  title: row.title ?? null,
  worktreePath: row.worktree_path,
  kind: row.kind === "bot_collaboration" ? "bot_collaboration" : "coding",
  targetBotId: row.target_bot_id === null ? null : BotId.make(row.target_bot_id),
  targetBotName: row.target_bot_name ?? null,
  callerName: row.caller_name ?? null,
  callerBotId:
    row.caller_bot_id === undefined || row.caller_bot_id === null
      ? null
      : BotId.make(row.caller_bot_id),
  callerEnvironmentId:
    row.caller_environment_id === undefined || row.caller_environment_id === null
      ? null
      : EnvironmentId.make(row.caller_environment_id),
  callerEnvironmentLabel: row.caller_environment_label ?? null,
  collaborationKind:
    row.collaboration_kind === "question" || row.collaboration_kind === "handoff"
      ? row.collaboration_kind
      : null,
  awaitingInput: row.awaiting_input === 1,
  remoteRunId:
    row.remote_run_id === undefined || row.remote_run_id === null
      ? null
      : RunId.make(row.remote_run_id),
  hopDepth: typeof row.hop_depth === "number" && row.hop_depth >= 0 ? row.hop_depth : 0,
  status:
    row.status === "completed" || row.status === "failed" || row.status === "cancelled"
      ? row.status
      : "running",
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

const toEscalation = (row: EscalationRow): StoredEscalation => ({
  id: BotEscalationId.make(row.id),
  botId: BotId.make(row.bot_id),
  channelId: BotChannelId.make(row.channel_id),
  bindingId: BotBindingId.make(row.binding_id),
  rootThreadId: ThreadId.make(row.root_thread_id),
  targetProjectId: ProjectId.make(row.target_project_id),
  targetEnvironmentId:
    row.target_environment_id === null ? null : EnvironmentId.make(row.target_environment_id),
  requestedRuntimeMode: decodeRuntimeMode(row.requested_runtime_mode),
  summary: row.summary,
  prompt: row.prompt,
  status: decodeEscalationStatus(row.status),
  launchedThreadId: row.launched_thread_id === null ? null : ThreadId.make(row.launched_thread_id),
  createdAt: IsoDateTime.make(row.created_at),
  expiresAt: IsoDateTime.make(row.expires_at),
});

export class BotStore extends Context.Service<
  BotStore,
  {
    readonly listProfilesWithMainThread: (
      botId?: BotId,
    ) => Effect.Effect<BotSnapshot["profiles"], BotStoreError>;
    readonly listProfiles: () => Effect.Effect<ReadonlyArray<BotProfile>, BotStoreError>;
    readonly getProfile: (id: BotId) => Effect.Effect<Option.Option<BotProfile>, BotStoreError>;
    readonly upsertProfile: (profile: BotProfile) => Effect.Effect<BotProfile, BotStoreError>;
    readonly deleteProfile: (id: BotId) => Effect.Effect<boolean, BotStoreError>;

    readonly listChannels: () => Effect.Effect<ReadonlyArray<BotChannel>, BotStoreError>;
    readonly getChannel: (
      id: BotChannelId,
    ) => Effect.Effect<Option.Option<BotChannel>, BotStoreError>;
    readonly getChannelByWebhookHookId: (
      hookId: string,
    ) => Effect.Effect<Option.Option<BotChannel>, BotStoreError>;
    readonly upsertChannel: (channel: BotChannel) => Effect.Effect<BotChannel, BotStoreError>;
    readonly deleteChannel: (id: BotChannelId) => Effect.Effect<boolean, BotStoreError>;

    readonly listActiveBindings: () => Effect.Effect<
      ReadonlyArray<StoredBotSessionBinding>,
      BotStoreError
    >;
    readonly getBindingById: (
      id: BotBindingId,
    ) => Effect.Effect<Option.Option<StoredBotSessionBinding>, BotStoreError>;
    readonly getActiveBindingByConversation: (
      channelId: BotChannelId,
      conversationKey: string,
    ) => Effect.Effect<Option.Option<StoredBotSessionBinding>, BotStoreError>;
    readonly getActiveBindingByThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<StoredBotSessionBinding>, BotStoreError>;
    readonly upsertBinding: (
      binding: StoredBotSessionBinding,
    ) => Effect.Effect<StoredBotSessionBinding, BotStoreError>;
    readonly archiveBinding: (id: BotBindingId) => Effect.Effect<boolean, BotStoreError>;
    readonly bumpBindingTurn: (
      id: BotBindingId,
      lastActiveAt: IsoDateTime,
    ) => Effect.Effect<void, BotStoreError>;

    readonly recordDeliveryIfNew: (
      record: BotDeliveryRecord,
    ) => Effect.Effect<
      { readonly inserted: boolean; readonly record: BotDeliveryRecord },
      BotStoreError
    >;
    readonly updateDelivery: (input: {
      readonly id: BotDeliveryId;
      readonly threadId?: ThreadId | null;
      readonly runId?: RunId | null;
      readonly replyMessageId?: string | null;
      readonly cardStatus?: BotDeliveryCardStatus;
      readonly outcome?: BotDeliveryOutcome;
      readonly errorCode?: string | null;
    }) => Effect.Effect<void, BotStoreError>;
    readonly listStreamingDeliveries: () => Effect.Effect<
      ReadonlyArray<BotDeliveryRecord>,
      BotStoreError
    >;
    readonly listDeliveriesByChannel: (
      channelId: BotChannelId,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<BotDeliveryRecord>, BotStoreError>;
    readonly countDeliveriesSince: (
      channelId: BotChannelId,
      sinceIso: string,
    ) => Effect.Effect<number, BotStoreError>;

    readonly createPairing: (
      pairing: BotPairingRequest,
    ) => Effect.Effect<BotPairingRequest, BotStoreError>;
    readonly getPairing: (
      id: BotPairingId,
    ) => Effect.Effect<Option.Option<BotPairingRequest>, BotStoreError>;
    readonly findPendingPairingForExternal: (
      channelId: BotChannelId,
      externalId: string,
    ) => Effect.Effect<Option.Option<BotPairingRequest>, BotStoreError>;
    readonly listPendingPairings: () => Effect.Effect<
      ReadonlyArray<BotPairingRequest>,
      BotStoreError
    >;
    readonly updatePairingStatus: (
      id: BotPairingId,
      status: BotPairingStatus,
    ) => Effect.Effect<Option.Option<BotPairingRequest>, BotStoreError>;

    readonly upsertDispatchedThread: (
      entry: StoredDispatchedThreadInput,
    ) => Effect.Effect<void, BotStoreError>;
    readonly getDispatchedThread: (
      childThreadId: ThreadId,
    ) => Effect.Effect<Option.Option<StoredDispatchedThread>, BotStoreError>;
    readonly listDispatchedByRoot: (
      rootThreadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<StoredDispatchedThread>, BotStoreError>;
    readonly listRecentDispatchedThreads: (
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<StoredDispatchedThread>, BotStoreError>;
    readonly listRecentCollaborations: (
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<StoredDispatchedThread>, BotStoreError>;
    readonly listExpiredWorktrees: (
      olderThanIso: string,
    ) => Effect.Effect<ReadonlyArray<StoredDispatchedThread>, BotStoreError>;
    readonly countRunningForTargetBot: (targetBotId: BotId) => Effect.Effect<number, BotStoreError>;
    readonly streamDispatchedChanges: (rootThreadId: ThreadId) => Stream.Stream<void>;

    readonly createEscalation: (
      escalation: StoredEscalation,
    ) => Effect.Effect<StoredEscalation, BotStoreError>;
    readonly getEscalation: (
      id: BotEscalationId,
    ) => Effect.Effect<Option.Option<StoredEscalation>, BotStoreError>;
    readonly listPendingEscalations: () => Effect.Effect<
      ReadonlyArray<StoredEscalation>,
      BotStoreError
    >;
    readonly updateEscalationStatus: (input: {
      readonly id: BotEscalationId;
      readonly status: BotEscalationStatus;
      readonly launchedThreadId?: ThreadId | null;
    }) => Effect.Effect<Option.Option<StoredEscalation>, BotStoreError>;

    readonly listRooms: () => Effect.Effect<ReadonlyArray<BotRoom>, BotStoreError>;
    readonly getRoom: (id: BotRoomId) => Effect.Effect<Option.Option<BotRoom>, BotStoreError>;
    readonly upsertRoom: (room: BotRoom) => Effect.Effect<BotRoom, BotStoreError>;
    readonly deleteRoom: (id: BotRoomId) => Effect.Effect<boolean, BotStoreError>;
    readonly listRoomMessages: (
      roomId: BotRoomId,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<BotRoomMessage>, BotStoreError>;
    readonly upsertRoomMessage: (
      message: BotRoomMessage,
    ) => Effect.Effect<BotRoomMessage, BotStoreError>;
    readonly getRoomMessageByDispatchedThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<BotRoomMessage>, BotStoreError>;
    readonly listRoomDispatchedThreadIds: (
      roomId: BotRoomId,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, BotStoreError>;

    readonly getEventCursor: (key: string) => Effect.Effect<number, BotStoreError>;
    readonly advanceEventCursor: (
      key: string,
      sequence: number,
    ) => Effect.Effect<number, BotStoreError>;

    readonly recordFactoryCreation: (input: {
      readonly botId: BotId;
      readonly callerThreadId: ThreadId;
      readonly createdAt: IsoDateTime;
    }) => Effect.Effect<void, BotStoreError>;
    readonly countFactoryCreationsSince: (input: {
      readonly callerThreadId: ThreadId;
      readonly sinceIso: string;
    }) => Effect.Effect<number, BotStoreError>;
  }
>()("t3/bot/BotStore") {}

const wrap =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, BotStoreError, R> =>
    effect.pipe(Effect.mapError((cause) => new BotStoreError({ operation, cause })));

/**
 * Self-contained idempotent schema bootstrap for Bot persistence so Bot tables stay decoupled from
 * upstream numbered Migrations.ts (avoiding migration-ID collisions on upstream sync).
 */
const ensureBotSchema = Effect.fn("BotStore.ensureBotSchema")(function* (sql: SqlClient.SqlClient) {
  const migrationTable = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `.pipe(Effect.orElseSucceed(() => [] as const));
  if (migrationTable.length > 0) {
    yield* sql`
      DELETE FROM effect_sql_migrations WHERE name IN ('BotChannels', 'BotCollaboration')
    `.pipe(Effect.ignore);
  }

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      avatar_json TEXT NOT NULL,
      workspace_project_id TEXT NOT NULL,
      allowed_project_ids_json TEXT NOT NULL DEFAULT '[]',
      default_model_selection_json TEXT NOT NULL,
      max_runtime_mode TEXT NOT NULL,
      system_prompt_prefix TEXT,
      tools_json TEXT NOT NULL,
      session_policy_json TEXT NOT NULL,
      quota_policy_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_channels (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bot_profiles(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      config_json TEXT NOT NULL,
      webhook_hook_id TEXT UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_session_bindings (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bot_profiles(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL REFERENCES bot_channels(id) ON DELETE CASCADE,
      conversation_key TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      chat_kind TEXT NOT NULL,
      display_label TEXT,
      override_project_id TEXT,
      override_environment_id TEXT,
      override_model_json TEXT,
      override_runtime_mode TEXT,
      reply_context_json TEXT,
      mirror_client_turns INTEGER NOT NULL DEFAULT 1,
      turn_count INTEGER NOT NULL DEFAULT 0,
      last_active_at TEXT NOT NULL,
      archived_at TEXT
    )
  `;

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_bindings_active_conv
    ON bot_session_bindings(channel_id, conversation_key)
    WHERE archived_at IS NULL
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_bindings_thread
    ON bot_session_bindings(thread_id)
    WHERE archived_at IS NULL
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_bindings_history ON bot_session_bindings(thread_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_deliveries (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES bot_channels(id) ON DELETE CASCADE,
      event_id TEXT,
      message_id TEXT,
      conversation_key TEXT,
      sender_label TEXT,
      thread_id TEXT,
      run_id TEXT,
      reply_message_id TEXT,
      card_status TEXT NOT NULL DEFAULT 'none',
      outcome TEXT NOT NULL,
      error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_deliveries_event
    ON bot_deliveries(channel_id, event_id)
    WHERE event_id IS NOT NULL
  `;

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_deliveries_message
    ON bot_deliveries(channel_id, message_id)
    WHERE message_id IS NOT NULL
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_deliveries_recovery
    ON bot_deliveries(card_status)
    WHERE card_status = 'streaming'
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_deliveries_recent
    ON bot_deliveries(channel_id, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_pairing_requests (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES bot_channels(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      external_id TEXT NOT NULL,
      display_name TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_pairing_pending
    ON bot_pairing_requests(channel_id, status, expires_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_dispatched_threads (
      child_thread_id TEXT PRIMARY KEY,
      bot_id TEXT REFERENCES bot_profiles(id) ON DELETE CASCADE,
      channel_id TEXT REFERENCES bot_channels(id) ON DELETE SET NULL,
      binding_id TEXT REFERENCES bot_session_bindings(id) ON DELETE SET NULL,
      root_thread_id TEXT NOT NULL,
      target_project_id TEXT NOT NULL,
      target_environment_id TEXT,
      target_environment_label TEXT,
      title TEXT,
      worktree_path TEXT,
      kind TEXT NOT NULL DEFAULT 'coding',
      target_bot_id TEXT,
      target_bot_name TEXT,
      caller_name TEXT,
      caller_bot_id TEXT,
      caller_environment_id TEXT,
      caller_environment_label TEXT,
      collaboration_kind TEXT,
      awaiting_input INTEGER NOT NULL DEFAULT 0,
      remote_run_id TEXT,
      hop_depth INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  const dispatchedCols = yield* sql<{ readonly name: string; readonly notnull: number }>`
    PRAGMA table_info(bot_dispatched_threads)
  `;
  const colNames = new Set(dispatchedCols.map((c) => c.name));
  if (!colNames.has("kind")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN kind TEXT NOT NULL DEFAULT 'coding'`;
  }
  if (!colNames.has("target_bot_id")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN target_bot_id TEXT`;
  }
  if (!colNames.has("target_bot_name")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN target_bot_name TEXT`;
  }
  if (!colNames.has("hop_depth")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN hop_depth INTEGER NOT NULL DEFAULT 0`;
  }
  if (!colNames.has("target_environment_label")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN target_environment_label TEXT`;
  }
  if (!colNames.has("title")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN title TEXT`;
  }
  if (!colNames.has("caller_name")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN caller_name TEXT`;
  }
  if (!colNames.has("caller_bot_id")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN caller_bot_id TEXT`;
  }
  if (!colNames.has("caller_environment_id")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN caller_environment_id TEXT`;
  }
  if (!colNames.has("caller_environment_label")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN caller_environment_label TEXT`;
  }
  if (!colNames.has("collaboration_kind")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN collaboration_kind TEXT`;
  }
  if (!colNames.has("awaiting_input")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN awaiting_input INTEGER NOT NULL DEFAULT 0`;
  }
  if (!colNames.has("remote_run_id")) {
    yield* sql`ALTER TABLE bot_dispatched_threads ADD COLUMN remote_run_id TEXT`;
  }
  const botIdCol = dispatchedCols.find((c) => c.name === "bot_id");
  if (botIdCol && botIdCol.notnull === 1) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          CREATE TABLE bot_dispatched_threads_v2 (
            child_thread_id TEXT PRIMARY KEY,
            bot_id TEXT REFERENCES bot_profiles(id) ON DELETE CASCADE,
            channel_id TEXT REFERENCES bot_channels(id) ON DELETE SET NULL,
            binding_id TEXT REFERENCES bot_session_bindings(id) ON DELETE SET NULL,
            root_thread_id TEXT NOT NULL,
            target_project_id TEXT NOT NULL,
            target_environment_id TEXT,
            target_environment_label TEXT,
            title TEXT,
            worktree_path TEXT,
            kind TEXT NOT NULL DEFAULT 'coding',
            target_bot_id TEXT,
            hop_depth INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'running',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `;
        yield* sql`
          INSERT INTO bot_dispatched_threads_v2 (
            child_thread_id, bot_id, channel_id, binding_id, root_thread_id,
            target_project_id, target_environment_id, target_environment_label, title,
            worktree_path, kind, target_bot_id, hop_depth, status, created_at, updated_at
          )
          SELECT
            child_thread_id, bot_id, channel_id, binding_id, root_thread_id,
            target_project_id, target_environment_id, target_environment_label, title,
            worktree_path, kind, target_bot_id, hop_depth, status, created_at, updated_at
          FROM bot_dispatched_threads
        `;
        yield* sql`DROP TABLE bot_dispatched_threads`;
        yield* sql`ALTER TABLE bot_dispatched_threads_v2 RENAME TO bot_dispatched_threads`;
      }),
    );
  }

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_dispatched_root
    ON bot_dispatched_threads(root_thread_id, status)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_dispatched_target_bot
    ON bot_dispatched_threads(target_bot_id, status)
    WHERE target_bot_id IS NOT NULL
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_escalations (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bot_profiles(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL REFERENCES bot_channels(id) ON DELETE CASCADE,
      binding_id TEXT NOT NULL REFERENCES bot_session_bindings(id) ON DELETE CASCADE,
      root_thread_id TEXT NOT NULL,
      target_project_id TEXT NOT NULL,
      target_environment_id TEXT,
      requested_runtime_mode TEXT NOT NULL,
      summary TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      launched_thread_id TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_escalations_pending
    ON bot_escalations(status, expires_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      member_bot_ids_json TEXT NOT NULL DEFAULT '[]',
      default_bot_id TEXT,
      group_soul TEXT,
      max_relay_hops INTEGER NOT NULL DEFAULT 3,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_room_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES bot_rooms(id) ON DELETE CASCADE,
      sender_kind TEXT NOT NULL,
      sender_bot_id TEXT,
      sender_label TEXT NOT NULL,
      text TEXT NOT NULL,
      dispatched_thread_id TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      hop_depth INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  const roomMsgCols = yield* sql<{ readonly name: string }>`PRAGMA table_info(bot_room_messages)`;
  if (!roomMsgCols.some((c) => c.name === "hop_depth")) {
    yield* sql`ALTER TABLE bot_room_messages ADD COLUMN hop_depth INTEGER NOT NULL DEFAULT 0`;
  }

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_room_messages_room
    ON bot_room_messages(room_id, created_at ASC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_event_cursor (
      key TEXT PRIMARY KEY,
      last_sequence INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_factory_creations (
      bot_id TEXT PRIMARY KEY,
      caller_thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_factory_creations_thread
    ON bot_factory_creations(caller_thread_id, created_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_bot_room_messages_thread
    ON bot_room_messages(dispatched_thread_id)
    WHERE dispatched_thread_id IS NOT NULL
  `;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* ensureBotSchema(sql).pipe(wrap("ensureBotSchema"));
  const dispatchedChangesPubSub = yield* PubSub.sliding<ThreadId>(64);

  // The first allowlisted user is the channel's owner DM target. Only app-created
  // homes can serve as fallback. A thread can have multiple bindings, so every
  // binding must qualify before the app may open it as a private conversation.
  const listProfilesWithMainThread = Effect.fn("BotStore.listProfilesWithMainThread")(function* (
    botId?: BotId,
  ) {
    const rows = yield* sql<ProfileRow & { main_thread_id: string | null }>`
      SELECT p.*, (
        SELECT t.thread_id
        FROM orchestration_v2_projection_threads t
        LEFT JOIN bot_session_bindings b ON b.thread_id = t.thread_id
        LEFT JOIN bot_channels c ON c.id = b.channel_id AND c.bot_id = p.id
        WHERE t.project_id = p.workspace_project_id
          AND t.deleted_at IS NULL AND t.archived_at IS NULL
          AND t.thread_id NOT GLOB 'bot-room:*' AND t.thread_id NOT GLOB 'bot-collab:*'
          AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
          AND json_extract(t.payload_json, '$.delegatedFrom') IS NULL
          AND NOT EXISTS (SELECT 1 FROM bot_dispatched_threads d WHERE d.child_thread_id = t.thread_id)
        GROUP BY t.thread_id
        HAVING MIN(CASE WHEN
            (b.bot_id = p.id AND b.archived_at IS NULL AND b.chat_kind = 'direct'
              AND (b.override_project_id IS NULL OR b.override_project_id = p.workspace_project_id)
              AND b.override_environment_id IS NULL AND c.kind IN ('feishu', 'telegram')
              AND b.conversation_key = c.kind || ':dm:' || json_extract(c.config_json, '$.allowedUserIds[0]'))
            OR (b.id IS NULL AND (
              SELECT event_type = 'thread.created' AND command_id GLOB 'bot-main:*'
                AND json_extract(payload_json, '$.projectId') = p.workspace_project_id
              FROM orchestration_events
              WHERE aggregate_kind = 'thread' AND stream_id = t.thread_id
              ORDER BY sequence LIMIT 1
            ))
          THEN 1 ELSE 0 END) = 1
        ORDER BY MAX(b.last_active_at) DESC, t.created_at ASC, t.thread_id ASC
        LIMIT 1
      ) AS main_thread_id
      FROM bot_profiles p
      ${botId === undefined ? sql`` : sql`WHERE p.id = ${botId}`}
      ORDER BY p.created_at ASC
    `.pipe(wrap("listProfilesWithMainThread"));
    return rows.map((row) => ({
      ...toProfile(row),
      ...(row.main_thread_id === null ? {} : { mainThreadId: ThreadId.make(row.main_thread_id) }),
    }));
  });

  const listProfiles = Effect.fn("BotStore.listProfiles")(function* () {
    const rows = yield* sql<ProfileRow>`SELECT * FROM bot_profiles ORDER BY created_at ASC`.pipe(
      wrap("listProfiles"),
    );
    return rows.map(toProfile);
  });

  const getProfile = Effect.fn("BotStore.getProfile")(function* (id: BotId) {
    const rows = yield* sql<ProfileRow>`SELECT * FROM bot_profiles WHERE id = ${id}`.pipe(
      wrap("getProfile"),
    );
    return rows[0] ? Option.some(toProfile(rows[0])) : Option.none();
  });

  const upsertProfile = Effect.fn("BotStore.upsertProfile")(function* (profile: BotProfile) {
    yield* sql`
      INSERT INTO bot_profiles (
        id, name, avatar_json, workspace_project_id, allowed_project_ids_json,
        default_model_selection_json, max_runtime_mode, system_prompt_prefix,
        tools_json, session_policy_json, quota_policy_json, enabled, created_at, updated_at
      ) VALUES (
        ${profile.id},
        ${profile.name},
        ${encodeJsonUnknown(profile.avatar)},
        ${profile.workspaceProjectId},
        ${encodeJsonUnknown(profile.allowedProjectIds)},
        ${encodeJsonUnknown(profile.defaultModelSelection)},
        ${profile.maxRuntimeMode},
        ${profile.systemPromptPrefix},
        ${encodeJsonUnknown(profile.tools)},
        ${encodeJsonUnknown({ ...profile.sessionPolicy, _dispatchPolicy: profile.dispatchPolicy })},
        ${encodeJsonUnknown(profile.quotaPolicy)},
        ${profile.enabled ? 1 : 0},
        ${profile.createdAt},
        ${profile.updatedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        avatar_json = excluded.avatar_json,
        workspace_project_id = excluded.workspace_project_id,
        allowed_project_ids_json = excluded.allowed_project_ids_json,
        default_model_selection_json = excluded.default_model_selection_json,
        max_runtime_mode = excluded.max_runtime_mode,
        system_prompt_prefix = excluded.system_prompt_prefix,
        tools_json = excluded.tools_json,
        session_policy_json = excluded.session_policy_json,
        quota_policy_json = excluded.quota_policy_json,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `.pipe(wrap("upsertProfile"));
    return profile;
  });

  const deleteProfile = Effect.fn("BotStore.deleteProfile")(function* (id: BotId) {
    const existing = yield* getProfile(id);
    if (Option.isNone(existing)) return false;
    yield* sql`DELETE FROM bot_profiles WHERE id = ${id}`.pipe(wrap("deleteProfile"));
    return true;
  });

  const listChannels = Effect.fn("BotStore.listChannels")(function* () {
    const rows = yield* sql<ChannelRow>`SELECT * FROM bot_channels ORDER BY created_at ASC`.pipe(
      wrap("listChannels"),
    );
    return rows.map(toChannel);
  });

  const getChannel = Effect.fn("BotStore.getChannel")(function* (id: BotChannelId) {
    const rows = yield* sql<ChannelRow>`SELECT * FROM bot_channels WHERE id = ${id}`.pipe(
      wrap("getChannel"),
    );
    return rows[0] ? Option.some(toChannel(rows[0])) : Option.none();
  });

  const getChannelByWebhookHookId = Effect.fn("BotStore.getChannelByWebhookHookId")(function* (
    hookId: string,
  ) {
    const rows =
      yield* sql<ChannelRow>`SELECT * FROM bot_channels WHERE webhook_hook_id = ${hookId}`.pipe(
        wrap("getChannelByWebhookHookId"),
      );
    return rows[0] ? Option.some(toChannel(rows[0])) : Option.none();
  });

  const upsertChannel = Effect.fn("BotStore.upsertChannel")(function* (channel: BotChannel) {
    yield* sql`
      INSERT INTO bot_channels (
        id, bot_id, kind, name, enabled, config_json, webhook_hook_id, created_at, updated_at
      ) VALUES (
        ${channel.id},
        ${channel.botId},
        ${channel.kind},
        ${channel.name},
        ${channel.enabled ? 1 : 0},
        ${encodeJsonUnknown(channel.config)},
        ${channel.webhookHookId},
        ${channel.createdAt},
        ${channel.updatedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        bot_id = excluded.bot_id,
        kind = excluded.kind,
        name = excluded.name,
        enabled = excluded.enabled,
        config_json = excluded.config_json,
        webhook_hook_id = excluded.webhook_hook_id,
        updated_at = excluded.updated_at
    `.pipe(wrap("upsertChannel"));
    return channel;
  });

  const deleteChannel = Effect.fn("BotStore.deleteChannel")(function* (id: BotChannelId) {
    const existing = yield* getChannel(id);
    if (Option.isNone(existing)) return false;
    yield* sql`DELETE FROM bot_channels WHERE id = ${id}`.pipe(wrap("deleteChannel"));
    return true;
  });

  const listActiveBindings = Effect.fn("BotStore.listActiveBindings")(function* () {
    const rows = yield* sql<BindingRow>`
      SELECT * FROM bot_session_bindings
      WHERE archived_at IS NULL
      ORDER BY last_active_at DESC
    `.pipe(wrap("listActiveBindings"));
    return rows.map(toBinding);
  });

  const getBindingById = Effect.fn("BotStore.getBindingById")(function* (id: BotBindingId) {
    const rows = yield* sql<BindingRow>`SELECT * FROM bot_session_bindings WHERE id = ${id}`.pipe(
      wrap("getBindingById"),
    );
    return rows[0] ? Option.some(toBinding(rows[0])) : Option.none();
  });

  const getActiveBindingByConversation = Effect.fn("BotStore.getActiveBindingByConversation")(
    function* (channelId: BotChannelId, conversationKey: string) {
      const rows = yield* sql<BindingRow>`
        SELECT * FROM bot_session_bindings
        WHERE channel_id = ${channelId}
          AND conversation_key = ${conversationKey}
          AND archived_at IS NULL
        LIMIT 1
      `.pipe(wrap("getActiveBindingByConversation"));
      return rows[0] ? Option.some(toBinding(rows[0])) : Option.none();
    },
  );

  const getActiveBindingByThread = Effect.fn("BotStore.getActiveBindingByThread")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<BindingRow>`
      SELECT * FROM bot_session_bindings
      WHERE thread_id = ${threadId} AND archived_at IS NULL
      LIMIT 1
    `.pipe(wrap("getActiveBindingByThread"));
    return rows[0] ? Option.some(toBinding(rows[0])) : Option.none();
  });

  const upsertBinding = Effect.fn("BotStore.upsertBinding")(function* (
    binding: StoredBotSessionBinding,
  ) {
    yield* sql`
      INSERT INTO bot_session_bindings (
        id, bot_id, channel_id, conversation_key, thread_id, chat_kind, display_label,
        override_project_id, override_environment_id, override_model_json, override_runtime_mode,
        reply_context_json, mirror_client_turns, turn_count, last_active_at, archived_at
      ) VALUES (
        ${binding.id},
        ${binding.botId},
        ${binding.channelId},
        ${binding.conversationKey},
        ${binding.threadId},
        ${binding.chatKind},
        ${binding.displayLabel},
        ${binding.overrideProjectId},
        ${binding.overrideEnvironmentId},
        ${binding.overrideModelSelection === null ? null : encodeJsonUnknown(binding.overrideModelSelection)},
        ${binding.overrideRuntimeMode},
        ${binding.replyContext === null ? null : encodeJsonUnknown(binding.replyContext)},
        ${binding.mirrorClientTurns ? 1 : 0},
        ${binding.turnCount},
        ${binding.lastActiveAt},
        ${binding.archivedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        thread_id = excluded.thread_id,
        display_label = excluded.display_label,
        override_project_id = excluded.override_project_id,
        override_environment_id = excluded.override_environment_id,
        override_model_json = excluded.override_model_json,
        override_runtime_mode = excluded.override_runtime_mode,
        reply_context_json = excluded.reply_context_json,
        mirror_client_turns = excluded.mirror_client_turns,
        turn_count = excluded.turn_count,
        last_active_at = excluded.last_active_at,
        archived_at = excluded.archived_at
    `.pipe(wrap("upsertBinding"));
    return binding;
  });

  const archiveBinding = Effect.fn("BotStore.archiveBinding")(function* (id: BotBindingId) {
    const existing = yield* getBindingById(id);
    if (Option.isNone(existing) || existing.value.archivedAt !== null) return false;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE bot_session_bindings SET archived_at = ${now} WHERE id = ${id}
    `.pipe(wrap("archiveBinding"));
    return true;
  });

  const bumpBindingTurn = Effect.fn("BotStore.bumpBindingTurn")(function* (
    id: BotBindingId,
    lastActiveAt: IsoDateTime,
  ) {
    yield* sql`
      UPDATE bot_session_bindings
      SET turn_count = turn_count + 1, last_active_at = ${lastActiveAt}
      WHERE id = ${id}
    `.pipe(wrap("bumpBindingTurn"));
  });

  const recordDeliveryIfNew = Effect.fn("BotStore.recordDeliveryIfNew")(function* (
    record: BotDeliveryRecord,
  ) {
    if (record.eventId !== null) {
      const dupEvent = yield* sql<DeliveryRow>`
        SELECT * FROM bot_deliveries
        WHERE channel_id = ${record.channelId} AND event_id = ${record.eventId}
        LIMIT 1
      `.pipe(wrap("recordDeliveryIfNew.checkEvent"));
      if (dupEvent[0]) {
        return { inserted: false, record: toDelivery(dupEvent[0]) };
      }
    }
    if (record.messageId !== null) {
      const dupMsg = yield* sql<DeliveryRow>`
        SELECT * FROM bot_deliveries
        WHERE channel_id = ${record.channelId} AND message_id = ${record.messageId}
        LIMIT 1
      `.pipe(wrap("recordDeliveryIfNew.checkMessage"));
      if (dupMsg[0]) {
        return { inserted: false, record: toDelivery(dupMsg[0]) };
      }
    }
    const inserted = yield* sql`
      INSERT OR IGNORE INTO bot_deliveries (
        id, channel_id, event_id, message_id, conversation_key, sender_label,
        thread_id, run_id, reply_message_id, card_status, outcome, error_code,
        created_at, updated_at
      ) VALUES (
        ${record.id},
        ${record.channelId},
        ${record.eventId},
        ${record.messageId},
        ${record.conversationKey},
        ${record.senderLabel},
        ${record.threadId},
        ${record.runId},
        ${record.replyMessageId},
        ${record.cardStatus},
        ${record.outcome},
        ${record.errorCode},
        ${record.createdAt},
        ${record.updatedAt}
      )
    `.pipe(wrap("recordDeliveryIfNew.insert"));
    void inserted;
    const stored = yield* sql<DeliveryRow>`
      SELECT * FROM bot_deliveries WHERE id = ${record.id} LIMIT 1
    `.pipe(wrap("recordDeliveryIfNew.verify"));
    if (stored[0]) {
      return { inserted: true, record: toDelivery(stored[0]) };
    }
    return { inserted: false, record };
  });

  const updateDelivery = Effect.fn("BotStore.updateDelivery")(function* (input: {
    readonly id: BotDeliveryId;
    readonly threadId?: ThreadId | null;
    readonly runId?: RunId | null;
    readonly replyMessageId?: string | null;
    readonly cardStatus?: BotDeliveryCardStatus;
    readonly outcome?: BotDeliveryOutcome;
    readonly errorCode?: string | null;
  }) {
    const existingRows = yield* sql<DeliveryRow>`
      SELECT * FROM bot_deliveries WHERE id = ${input.id} LIMIT 1
    `.pipe(wrap("updateDelivery.select"));
    const current = existingRows[0];
    if (!current) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE bot_deliveries
      SET
        thread_id = ${input.threadId === undefined ? current.thread_id : input.threadId},
        run_id = ${input.runId === undefined ? current.run_id : input.runId},
        reply_message_id = ${input.replyMessageId === undefined ? current.reply_message_id : input.replyMessageId},
        card_status = ${input.cardStatus ?? current.card_status},
        outcome = ${input.outcome ?? current.outcome},
        error_code = ${input.errorCode === undefined ? current.error_code : input.errorCode},
        updated_at = ${now}
      WHERE id = ${input.id}
    `.pipe(wrap("updateDelivery.update"));
  });

  const listStreamingDeliveries = Effect.fn("BotStore.listStreamingDeliveries")(function* () {
    const rows = yield* sql<DeliveryRow>`
      SELECT * FROM bot_deliveries WHERE card_status = 'streaming' ORDER BY created_at ASC
    `.pipe(wrap("listStreamingDeliveries"));
    return rows.map(toDelivery);
  });

  const listDeliveriesByChannel = Effect.fn("BotStore.listDeliveriesByChannel")(function* (
    channelId: BotChannelId,
    limit: number,
  ) {
    const rows = yield* sql<DeliveryRow>`
      SELECT * FROM bot_deliveries
      WHERE channel_id = ${channelId}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `.pipe(wrap("listDeliveriesByChannel"));
    return rows.map(toDelivery);
  });

  const countDeliveriesSince = Effect.fn("BotStore.countDeliveriesSince")(function* (
    channelId: BotChannelId,
    sinceIso: string,
  ) {
    const rows = yield* sql<{ readonly cnt: number }>`
      SELECT COUNT(*) as cnt FROM bot_deliveries
      WHERE channel_id = ${channelId}
        AND outcome = 'accepted'
        AND created_at >= ${sinceIso}
    `.pipe(wrap("countDeliveriesSince"));
    return rows[0]?.cnt ?? 0;
  });

  const createPairing = Effect.fn("BotStore.createPairing")(function* (pairing: BotPairingRequest) {
    yield* sql`
      INSERT INTO bot_pairing_requests (
        id, channel_id, code, target_kind, external_id, display_name, status, created_at, expires_at
      ) VALUES (
        ${pairing.id},
        ${pairing.channelId},
        ${pairing.code},
        ${pairing.targetKind},
        ${pairing.externalId},
        ${pairing.displayName},
        ${pairing.status},
        ${pairing.createdAt},
        ${pairing.expiresAt}
      )
    `.pipe(wrap("createPairing"));
    return pairing;
  });

  const getPairing = Effect.fn("BotStore.getPairing")(function* (id: BotPairingId) {
    const rows = yield* sql<PairingRow>`
      SELECT * FROM bot_pairing_requests WHERE id = ${id} LIMIT 1
    `.pipe(wrap("getPairing"));
    return rows[0] ? Option.some(toPairing(rows[0])) : Option.none();
  });

  const findPendingPairingForExternal = Effect.fn("BotStore.findPendingPairingForExternal")(
    function* (channelId: BotChannelId, externalId: string) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql<PairingRow>`
        SELECT * FROM bot_pairing_requests
        WHERE channel_id = ${channelId}
          AND external_id = ${externalId}
          AND status = 'pending'
          AND expires_at > ${now}
        ORDER BY created_at DESC
        LIMIT 1
      `.pipe(wrap("findPendingPairingForExternal"));
      return rows[0] ? Option.some(toPairing(rows[0])) : Option.none();
    },
  );

  const listPendingPairings = Effect.fn("BotStore.listPendingPairings")(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<PairingRow>`
      SELECT * FROM bot_pairing_requests
      WHERE status = 'pending' AND expires_at > ${now}
      ORDER BY created_at DESC
    `.pipe(wrap("listPendingPairings"));
    return rows.map(toPairing);
  });

  const updatePairingStatus = Effect.fn("BotStore.updatePairingStatus")(function* (
    id: BotPairingId,
    status: BotPairingStatus,
  ) {
    const existing = yield* getPairing(id);
    if (Option.isNone(existing)) return Option.none();
    yield* sql`
      UPDATE bot_pairing_requests SET status = ${status} WHERE id = ${id}
    `.pipe(wrap("updatePairingStatus"));
    return Option.some({ ...existing.value, status });
  });

  const upsertDispatchedThread = Effect.fn("BotStore.upsertDispatchedThread")(function* (
    entry: StoredDispatchedThreadInput,
  ) {
    yield* sql`
      INSERT INTO bot_dispatched_threads (
        child_thread_id, bot_id, channel_id, binding_id, root_thread_id,
        target_project_id, target_environment_id, target_environment_label, title,
        worktree_path, kind, target_bot_id, target_bot_name, caller_name, caller_bot_id,
        caller_environment_id, caller_environment_label, collaboration_kind,
        awaiting_input, remote_run_id, hop_depth, status, created_at, updated_at
      ) VALUES (
        ${entry.childThreadId},
        ${entry.botId},
        ${entry.channelId},
        ${entry.bindingId},
        ${entry.rootThreadId},
        ${entry.targetProjectId},
        ${entry.targetEnvironmentId},
        ${entry.targetEnvironmentLabel},
        ${entry.title},
        ${entry.worktreePath},
        ${entry.kind},
        ${entry.targetBotId},
        ${entry.targetBotName ?? null},
        ${entry.callerName ?? null},
        ${entry.callerBotId ?? null},
        ${entry.callerEnvironmentId ?? null},
        ${entry.callerEnvironmentLabel ?? null},
        ${entry.collaborationKind ?? null},
        ${entry.awaitingInput ? 1 : 0},
        ${entry.remoteRunId ?? null},
        ${entry.hopDepth},
        ${entry.status},
        ${entry.createdAt},
        ${entry.updatedAt}
      )
      ON CONFLICT(child_thread_id) DO UPDATE SET
        status = excluded.status,
        target_environment_id = COALESCE(excluded.target_environment_id, bot_dispatched_threads.target_environment_id),
        target_environment_label = COALESCE(excluded.target_environment_label, bot_dispatched_threads.target_environment_label),
        title = COALESCE(excluded.title, bot_dispatched_threads.title),
        worktree_path = excluded.worktree_path,
        kind = excluded.kind,
        target_bot_id = COALESCE(excluded.target_bot_id, bot_dispatched_threads.target_bot_id),
        target_bot_name = COALESCE(excluded.target_bot_name, bot_dispatched_threads.target_bot_name),
        caller_name = COALESCE(excluded.caller_name, bot_dispatched_threads.caller_name),
        caller_bot_id = COALESCE(excluded.caller_bot_id, bot_dispatched_threads.caller_bot_id),
        caller_environment_id = COALESCE(excluded.caller_environment_id, bot_dispatched_threads.caller_environment_id),
        caller_environment_label = COALESCE(excluded.caller_environment_label, bot_dispatched_threads.caller_environment_label),
        collaboration_kind = COALESCE(excluded.collaboration_kind, bot_dispatched_threads.collaboration_kind),
        awaiting_input = excluded.awaiting_input,
        remote_run_id = COALESCE(excluded.remote_run_id, bot_dispatched_threads.remote_run_id),
        hop_depth = excluded.hop_depth,
        updated_at = excluded.updated_at
    `.pipe(wrap("upsertDispatchedThread"));
    yield* PubSub.publish(dispatchedChangesPubSub, entry.rootThreadId);
  });

  const streamDispatchedChanges = (rootThreadId: ThreadId): Stream.Stream<void> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(dispatchedChangesPubSub);
        const live = Stream.fromSubscription(subscription).pipe(
          Stream.filter((changedRootId) => changedRootId === rootThreadId),
          Stream.as(undefined),
        );
        // Emit one immediate post-subscribe re-check so changes between the initial read and
        // PubSub subscription are never missed.
        return Stream.concat(Stream.make(undefined), live);
      }),
    );

  const getDispatchedThread = Effect.fn("BotStore.getDispatchedThread")(function* (
    childThreadId: ThreadId,
  ) {
    const rows = yield* sql<DispatchedRow>`
      SELECT * FROM bot_dispatched_threads WHERE child_thread_id = ${childThreadId} LIMIT 1
    `.pipe(wrap("getDispatchedThread"));
    return rows[0] ? Option.some(toDispatched(rows[0])) : Option.none();
  });

  const listDispatchedByRoot = Effect.fn("BotStore.listDispatchedByRoot")(function* (
    rootThreadId: ThreadId,
  ) {
    const rows = yield* sql<DispatchedRow>`
      SELECT * FROM bot_dispatched_threads
      WHERE root_thread_id = ${rootThreadId}
      ORDER BY created_at DESC
    `.pipe(wrap("listDispatchedByRoot"));
    return rows.map(toDispatched);
  });

  const listRecentDispatchedThreads = Effect.fn("BotStore.listRecentDispatchedThreads")(function* (
    limit = 40,
  ) {
    const rows = yield* sql<DispatchedRow>`
      SELECT * FROM bot_dispatched_threads
      ORDER BY updated_at DESC
      LIMIT ${limit}
    `.pipe(wrap("listRecentDispatchedThreads"));
    return rows.map(toDispatched);
  });

  const listRecentCollaborations = Effect.fn("BotStore.listRecentCollaborations")(function* (
    limit = 40,
  ) {
    const rows = yield* sql<DispatchedRow>`
      SELECT * FROM bot_dispatched_threads
      WHERE kind = 'bot_collaboration'
      ORDER BY updated_at DESC
      LIMIT ${limit}
    `.pipe(wrap("listRecentCollaborations"));
    return rows.map(toDispatched);
  });

  const listExpiredWorktrees = Effect.fn("BotStore.listExpiredWorktrees")(function* (
    olderThanIso: string,
  ) {
    const rows = yield* sql<DispatchedRow>`
      SELECT * FROM bot_dispatched_threads
      WHERE worktree_path IS NOT NULL
        AND status != 'running'
        AND updated_at < ${olderThanIso}
    `.pipe(wrap("listExpiredWorktrees"));
    return rows.map(toDispatched);
  });

  const countRunningForTargetBot = Effect.fn("BotStore.countRunningForTargetBot")(function* (
    targetBotId: BotId,
  ) {
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) as count FROM bot_dispatched_threads
      WHERE target_bot_id = ${targetBotId} AND status = 'running'
    `.pipe(wrap("countRunningForTargetBot"));
    return rows[0]?.count ?? 0;
  });

  const createEscalation = Effect.fn("BotStore.createEscalation")(function* (
    escalation: StoredEscalation,
  ) {
    yield* sql`
      INSERT INTO bot_escalations (
        id, bot_id, channel_id, binding_id, root_thread_id,
        target_project_id, target_environment_id, requested_runtime_mode,
        summary, prompt, status, launched_thread_id, created_at, expires_at
      ) VALUES (
        ${escalation.id},
        ${escalation.botId},
        ${escalation.channelId},
        ${escalation.bindingId},
        ${escalation.rootThreadId},
        ${escalation.targetProjectId},
        ${escalation.targetEnvironmentId},
        ${escalation.requestedRuntimeMode},
        ${escalation.summary},
        ${escalation.prompt},
        ${escalation.status},
        ${escalation.launchedThreadId},
        ${escalation.createdAt},
        ${escalation.expiresAt}
      )
    `.pipe(wrap("createEscalation"));
    return escalation;
  });

  const getEscalation = Effect.fn("BotStore.getEscalation")(function* (id: BotEscalationId) {
    const rows = yield* sql<EscalationRow>`
      SELECT * FROM bot_escalations WHERE id = ${id} LIMIT 1
    `.pipe(wrap("getEscalation"));
    return rows[0] ? Option.some(toEscalation(rows[0])) : Option.none();
  });

  const listPendingEscalations = Effect.fn("BotStore.listPendingEscalations")(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<EscalationRow>`
      SELECT * FROM bot_escalations
      WHERE status = 'pending' AND expires_at > ${now}
      ORDER BY created_at DESC
    `.pipe(wrap("listPendingEscalations"));
    return rows.map(toEscalation);
  });

  const updateEscalationStatus = Effect.fn("BotStore.updateEscalationStatus")(function* (input: {
    readonly id: BotEscalationId;
    readonly status: BotEscalationStatus;
    readonly launchedThreadId?: ThreadId | null;
  }) {
    const existing = yield* getEscalation(input.id);
    if (Option.isNone(existing)) return Option.none();
    const launchedThreadId =
      input.launchedThreadId === undefined
        ? existing.value.launchedThreadId
        : input.launchedThreadId;
    yield* sql`
      UPDATE bot_escalations
      SET status = ${input.status}, launched_thread_id = ${launchedThreadId}
      WHERE id = ${input.id}
    `.pipe(wrap("updateEscalationStatus"));
    return Option.some({ ...existing.value, status: input.status, launchedThreadId });
  });

  const listRooms = Effect.fn("BotStore.listRooms")(function* () {
    const rows = yield* sql<RoomRow>`
      SELECT * FROM bot_rooms ORDER BY updated_at DESC
    `.pipe(wrap("listRooms"));
    return rows.map(toRoom);
  });

  const getRoom = Effect.fn("BotStore.getRoom")(function* (id: BotRoomId) {
    const rows = yield* sql<RoomRow>`
      SELECT * FROM bot_rooms WHERE id = ${id} LIMIT 1
    `.pipe(wrap("getRoom"));
    return rows[0] ? Option.some(toRoom(rows[0])) : Option.none();
  });

  const upsertRoom = Effect.fn("BotStore.upsertRoom")(function* (room: BotRoom) {
    yield* sql`
      INSERT INTO bot_rooms (
        id, name, member_bot_ids_json, default_bot_id, group_soul, max_relay_hops,
        created_at, updated_at
      ) VALUES (
        ${room.id},
        ${room.name},
        ${encodeJsonUnknown(room.memberBotIds)},
        ${room.defaultBotId},
        ${room.groupSoul},
        ${room.maxRelayHops},
        ${room.createdAt},
        ${room.updatedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        member_bot_ids_json = excluded.member_bot_ids_json,
        default_bot_id = excluded.default_bot_id,
        group_soul = excluded.group_soul,
        max_relay_hops = excluded.max_relay_hops,
        updated_at = excluded.updated_at
    `.pipe(wrap("upsertRoom"));
    return room;
  });

  const deleteRoom = Effect.fn("BotStore.deleteRoom")(function* (id: BotRoomId) {
    const existing = yield* getRoom(id);
    if (Option.isNone(existing)) return false;
    yield* sql`DELETE FROM bot_rooms WHERE id = ${id}`.pipe(wrap("deleteRoom"));
    return true;
  });

  const listRoomMessages = Effect.fn("BotStore.listRoomMessages")(function* (
    roomId: BotRoomId,
    limit = 100,
  ) {
    // Use rowid as a tie-breaker so messages created within the same millisecond always stay in insertion order (user before bot).
    const rows = yield* sql<RoomMessageRow>`
      SELECT * FROM (
        SELECT rowid AS _seq, * FROM bot_room_messages
        WHERE room_id = ${roomId}
        ORDER BY created_at DESC, _seq DESC
        LIMIT ${limit}
      ) ORDER BY created_at ASC, _seq ASC
    `.pipe(wrap("listRoomMessages"));
    return rows.map(toRoomMessage);
  });

  const upsertRoomMessage = Effect.fn("BotStore.upsertRoomMessage")(function* (
    message: BotRoomMessage,
  ) {
    yield* sql`
      INSERT INTO bot_room_messages (
        id, room_id, sender_kind, sender_bot_id, sender_label, text,
        dispatched_thread_id, status, hop_depth, created_at, updated_at
      ) VALUES (
        ${message.id},
        ${message.roomId},
        ${message.senderKind},
        ${message.senderBotId},
        ${message.senderLabel},
        ${message.text},
        ${message.dispatchedThreadId},
        ${message.status},
        ${message.hopDepth},
        ${message.createdAt},
        ${message.updatedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        text = excluded.text,
        dispatched_thread_id = excluded.dispatched_thread_id,
        status = excluded.status,
        hop_depth = excluded.hop_depth,
        updated_at = excluded.updated_at
    `.pipe(wrap("upsertRoomMessage"));
    return message;
  });

  const getRoomMessageByDispatchedThread = Effect.fn("BotStore.getRoomMessageByDispatchedThread")(
    function* (threadId: ThreadId) {
      // Persistent per-(room, bot) threads are reused across turns; settle the oldest in-flight room message FIFO.
      const rows = yield* sql<RoomMessageRow>`
        SELECT * FROM bot_room_messages
        WHERE dispatched_thread_id = ${threadId} AND status = 'running'
        ORDER BY created_at ASC, rowid ASC
        LIMIT 1
      `.pipe(wrap("getRoomMessageByDispatchedThread"));
      return rows[0] ? Option.some(toRoomMessage(rows[0])) : Option.none();
    },
  );

  const listRoomDispatchedThreadIds = Effect.fn("BotStore.listRoomDispatchedThreadIds")(function* (
    roomId: BotRoomId,
  ) {
    const rows = yield* sql<{ readonly dispatched_thread_id: string }>`
      SELECT DISTINCT dispatched_thread_id FROM bot_room_messages
      WHERE room_id = ${roomId} AND dispatched_thread_id IS NOT NULL
    `.pipe(wrap("listRoomDispatchedThreadIds"));
    return rows.map((row) => ThreadId.make(row.dispatched_thread_id));
  });

  const getEventCursor = Effect.fn("BotStore.getEventCursor")(function* (key: string) {
    const rows = yield* sql<{ readonly last_sequence: number | bigint }>`
      SELECT last_sequence FROM bot_event_cursor WHERE key = ${key} LIMIT 1
    `.pipe(wrap("getEventCursor"));
    return Number(rows[0]?.last_sequence ?? 0);
  });

  const advanceEventCursor = Effect.fn("BotStore.advanceEventCursor")(function* (
    key: string,
    sequence: number,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const normalized = Math.max(0, Math.floor(sequence));
    yield* sql`
      INSERT INTO bot_event_cursor (key, last_sequence, updated_at)
      VALUES (${key}, ${normalized}, ${nowIso})
      ON CONFLICT(key) DO UPDATE SET
        last_sequence = MAX(bot_event_cursor.last_sequence, excluded.last_sequence),
        updated_at = excluded.updated_at
    `.pipe(wrap("advanceEventCursor"));
    return yield* getEventCursor(key);
  });

  const recordFactoryCreation = Effect.fn("BotStore.recordFactoryCreation")(function* (input: {
    readonly botId: BotId;
    readonly callerThreadId: ThreadId;
    readonly createdAt: IsoDateTime;
  }) {
    yield* sql`
      INSERT OR REPLACE INTO bot_factory_creations (bot_id, caller_thread_id, created_at)
      VALUES (${input.botId}, ${input.callerThreadId}, ${input.createdAt})
    `.pipe(wrap("recordFactoryCreation"));
  });

  const countFactoryCreationsSince = Effect.fn("BotStore.countFactoryCreationsSince")(
    function* (input: { readonly callerThreadId: ThreadId; readonly sinceIso: string }) {
      const rows = yield* sql<{ readonly count: number | bigint }>`
        SELECT COUNT(*) AS count FROM bot_factory_creations
        WHERE caller_thread_id = ${input.callerThreadId} AND created_at >= ${input.sinceIso}
      `.pipe(wrap("countFactoryCreationsSince"));
      return Number(rows[0]?.count ?? 0);
    },
  );

  return BotStore.of({
    listProfiles,
    listProfilesWithMainThread,
    getProfile,
    upsertProfile,
    deleteProfile,
    listChannels,
    getChannel,
    getChannelByWebhookHookId,
    upsertChannel,
    deleteChannel,
    listActiveBindings,
    getBindingById,
    getActiveBindingByConversation,
    getActiveBindingByThread,
    upsertBinding,
    archiveBinding,
    bumpBindingTurn,
    recordDeliveryIfNew,
    updateDelivery,
    listStreamingDeliveries,
    listDeliveriesByChannel,
    countDeliveriesSince,
    createPairing,
    getPairing,
    findPendingPairingForExternal,
    listPendingPairings,
    updatePairingStatus,
    upsertDispatchedThread,
    getDispatchedThread,
    listDispatchedByRoot,
    listRecentDispatchedThreads,
    listRecentCollaborations,
    listExpiredWorktrees,
    countRunningForTargetBot,
    streamDispatchedChanges,
    createEscalation,
    getEscalation,
    listPendingEscalations,
    updateEscalationStatus,
    listRooms,
    getRoom,
    upsertRoom,
    deleteRoom,
    listRoomMessages,
    upsertRoomMessage,
    getRoomMessageByDispatchedThread,
    listRoomDispatchedThreadIds,
    getEventCursor,
    advanceEventCursor,
    recordFactoryCreation,
    countFactoryCreationsSince,
  });
});

export const layer = Layer.effect(BotStore, make);
