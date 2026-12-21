import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export function isBotWorkspaceProjectId(projectId: string | null | undefined): boolean {
  return projectId?.startsWith("bot:") === true || projectId?.startsWith("project:bot:") === true;
}

export function isBotWorkspaceThread(thread: {
  readonly projectId?: string;
  readonly id?: string;
}): boolean {
  return (
    isBotWorkspaceProjectId(thread.projectId) ||
    thread.id?.startsWith("bot-room:") === true ||
    thread.id?.startsWith("bot-collab:") === true
  );
}

export const BotId = TrimmedNonEmptyString.pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;

export const BotChannelId = TrimmedNonEmptyString.pipe(Schema.brand("BotChannelId"));
export type BotChannelId = typeof BotChannelId.Type;

export const BotBindingId = TrimmedNonEmptyString.pipe(Schema.brand("BotBindingId"));
export type BotBindingId = typeof BotBindingId.Type;

export const BotPairingId = TrimmedNonEmptyString.pipe(Schema.brand("BotPairingId"));
export type BotPairingId = typeof BotPairingId.Type;

export const BotDeliveryId = TrimmedNonEmptyString.pipe(Schema.brand("BotDeliveryId"));
export type BotDeliveryId = typeof BotDeliveryId.Type;

export const BotEscalationId = TrimmedNonEmptyString.pipe(Schema.brand("BotEscalationId"));
export type BotEscalationId = typeof BotEscalationId.Type;

export const BotRoomId = TrimmedNonEmptyString.pipe(Schema.brand("BotRoomId"));
export type BotRoomId = typeof BotRoomId.Type;

export const BotRoomMessageId = TrimmedNonEmptyString.pipe(Schema.brand("BotRoomMessageId"));
export type BotRoomMessageId = typeof BotRoomMessageId.Type;

export const BotLivingShape = Schema.Literals([
  "pebble",
  "squircle",
  "circle",
  "cloud",
  "droplet",
  "capsule",
  "hexagon",
  "star",
]);
export type BotLivingShape = typeof BotLivingShape.Type;

export const BotLivingPalette = Schema.Literals([
  "cobalt",
  "coral",
  "emerald",
  "violet",
  "rose",
  "amber",
  "teal",
  "indigo",
  "ink",
  "cream",
]);
export type BotLivingPalette = typeof BotLivingPalette.Type;

export const BotLivingAvatar = Schema.Struct({
  kind: Schema.Literal("living"),
  shape: BotLivingShape.pipe(Schema.withDecodingDefault(Effect.succeed("pebble" as const))),
  palette: BotLivingPalette.pipe(Schema.withDecodingDefault(Effect.succeed("cobalt" as const))),
  seed: TrimmedNonEmptyString.pipe(Schema.withDecodingDefault(Effect.succeed("t3-bot"))),
});
export type BotLivingAvatar = typeof BotLivingAvatar.Type;

export const BotWinkfoldVariant = Schema.Literals(["blocks", "doodles", "bloom", "profiles"]);
export type BotWinkfoldVariant = typeof BotWinkfoldVariant.Type;

export const BotWinkfoldShape = Schema.Literals(["auto", "circle", "squircle", "square"]);
export type BotWinkfoldShape = typeof BotWinkfoldShape.Type;

export const BotWinkfoldPalette = Schema.Literals([
  "sunny",
  "vivid",
  "pastel",
  "editorial",
  "ocean",
  "candy",
  "earth",
  "mono",
  "boring",
]);
export type BotWinkfoldPalette = typeof BotWinkfoldPalette.Type;

export const BotWinkfoldAvatar = Schema.Struct({
  kind: Schema.Literal("winkfold"),
  variant: BotWinkfoldVariant.pipe(Schema.withDecodingDefault(Effect.succeed("bloom" as const))),
  seed: TrimmedNonEmptyString.pipe(Schema.withDecodingDefault(Effect.succeed("t3-bot"))),
  avatarId: Schema.NullOr(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  shape: BotWinkfoldShape.pipe(Schema.withDecodingDefault(Effect.succeed("circle" as const))),
  palette: Schema.NullOr(BotWinkfoldPalette).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type BotWinkfoldAvatar = typeof BotWinkfoldAvatar.Type;

export const BotBloubAvatar = Schema.Struct({
  kind: Schema.Literal("bloub"),
  shape: Schema.Literals([
    "circle",
    "squircle",
    "cloud",
    "capsule",
    "triangle",
    "hexagon",
    "diamond",
    "teardrop",
  ]).pipe(Schema.withDecodingDefault(Effect.succeed("cloud" as const))),
  color: TrimmedNonEmptyString.pipe(Schema.withDecodingDefault(Effect.succeed("#18181b"))),
  expression: TrimmedNonEmptyString.pipe(Schema.withDecodingDefault(Effect.succeed("neutral"))),
});
export type BotBloubAvatar = typeof BotBloubAvatar.Type;

export const BotAssetAvatar = Schema.Struct({
  kind: Schema.Literal("asset"),
  assetPath: TrimmedNonEmptyString,
});
export type BotAssetAvatar = typeof BotAssetAvatar.Type;

export const BotAvatar = Schema.Union([
  BotLivingAvatar,
  BotWinkfoldAvatar,
  BotBloubAvatar,
  BotAssetAvatar,
]);
export type BotAvatar = typeof BotAvatar.Type;

export const DEFAULT_BOT_AVATAR: BotAvatar = {
  kind: "living",
  shape: "pebble",
  palette: "cobalt",
  seed: "t3-bot",
};

export const BotToolBinding = Schema.Struct({
  skillPolicy: Schema.Literals(["inherit", "allowlist"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("inherit" as const)),
  ),
  allowedSkills: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  mcpServerOverrides: Schema.Record(TrimmedNonEmptyString, Schema.Boolean).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type BotToolBinding = typeof BotToolBinding.Type;

export const DEFAULT_BOT_TOOL_BINDING: BotToolBinding = {
  skillPolicy: "inherit",
  allowedSkills: [],
  mcpServerOverrides: {},
};

export const BotSessionPolicy = Schema.Struct({
  inboundDebounceMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5_000 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(1_500)),
  ),
  autoRolloverIdleHours: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 720 })),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(24))),
  autoRolloverMaxTurns: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 500 })),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(80))),
  keepSessionWarmMinutes: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 240 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(30)),
  ),
});
export type BotSessionPolicy = typeof BotSessionPolicy.Type;

export const DEFAULT_BOT_SESSION_POLICY: BotSessionPolicy = {
  inboundDebounceMs: 1_500,
  autoRolloverIdleHours: 24,
  autoRolloverMaxTurns: 80,
  keepSessionWarmMinutes: 30,
};

export const BotQuotaPolicy = Schema.Struct({
  maxConcurrentRuns: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
  rateLimitPerMinute: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(30)),
  ),
  dailyTurnLimit: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  turnTimeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 30_000, maximum: 3_600_000 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(900_000)),
  ),
});
export type BotQuotaPolicy = typeof BotQuotaPolicy.Type;

export const DEFAULT_BOT_QUOTA_POLICY: BotQuotaPolicy = {
  maxConcurrentRuns: 3,
  rateLimitPerMinute: 30,
  dailyTurnLimit: null,
  turnTimeoutMs: 900_000,
};

export const BotDispatchPolicy = Schema.Struct({
  workerModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  defaultEnvironmentId: Schema.NullOr(EnvironmentId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  allowedEnvironmentIds: Schema.Array(EnvironmentId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type BotDispatchPolicy = typeof BotDispatchPolicy.Type;

export const DEFAULT_BOT_DISPATCH_POLICY: BotDispatchPolicy = {
  workerModelSelection: null,
  defaultEnvironmentId: null,
  allowedEnvironmentIds: [],
};

export const BotDispatchedThreadKind = Schema.Literals(["coding", "bot_collaboration"]);
export type BotDispatchedThreadKind = typeof BotDispatchedThreadKind.Type;

export const BotDispatchedThreadStatus = Schema.Literals([
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type BotDispatchedThreadStatus = typeof BotDispatchedThreadStatus.Type;

export const BotCollaborationKind = Schema.Literals(["question", "handoff"]);
export type BotCollaborationKind = typeof BotCollaborationKind.Type;

export const BotDispatchedThreadSummary = Schema.Struct({
  childThreadId: ThreadId,
  botId: Schema.NullOr(BotId),
  rootThreadId: ThreadId,
  targetProjectId: ProjectId,
  targetEnvironmentId: Schema.NullOr(EnvironmentId),
  targetEnvironmentLabel: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  title: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  worktreePath: Schema.NullOr(Schema.String),
  kind: BotDispatchedThreadKind.pipe(Schema.withDecodingDefault(Effect.succeed("coding" as const))),
  targetBotId: Schema.NullOr(BotId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  targetBotName: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  callerName: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  callerBotId: Schema.NullOr(BotId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  callerEnvironmentId: Schema.NullOr(EnvironmentId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  callerEnvironmentLabel: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  collaborationKind: Schema.NullOr(BotCollaborationKind).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  awaitingInput: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  hopDepth: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  status: BotDispatchedThreadStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotDispatchedThreadSummary = typeof BotDispatchedThreadSummary.Type;

export const BotMcpSummary = Schema.Struct({
  botId: BotId,
  name: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  isSelf: Schema.Boolean,
  environmentId: Schema.optional(EnvironmentId),
  environmentLabel: Schema.optional(Schema.String),
  isLocal: Schema.optional(Schema.Boolean),
  roleSummary: Schema.String,
  model: Schema.String,
  maxRuntimeMode: RuntimeMode,
  connectedChannels: NonNegativeInt,
  workspaceProjectId: ProjectId,
});
export type BotMcpSummary = typeof BotMcpSummary.Type;

export const BotMcpRemoteEnvironmentError = Schema.Struct({
  environmentId: EnvironmentId,
  environmentLabel: Schema.String,
  error: Schema.String,
});
export type BotMcpRemoteEnvironmentError = typeof BotMcpRemoteEnvironmentError.Type;

export const BotMcpListResult = Schema.Struct({
  currentBotId: Schema.NullOr(BotId),
  environmentId: Schema.optional(EnvironmentId),
  bots: Schema.Array(BotMcpSummary),
  unreachableEnvironments: Schema.optional(Schema.Array(BotMcpRemoteEnvironmentError)),
});
export type BotMcpListResult = typeof BotMcpListResult.Type;

export const BotMcpAskResult = Schema.Struct({
  targetBotId: BotId,
  targetBotName: TrimmedNonEmptyString,
  environmentId: Schema.optional(EnvironmentId),
  environmentLabel: Schema.optional(Schema.String),
  threadId: ThreadId,
  runId: Schema.optional(Schema.NullOr(RunId)),
  link: Schema.String,
  kind: BotCollaborationKind,
  hopDepth: NonNegativeInt,
  status: Schema.Literal("running"),
  next: Schema.String,
});
export type BotMcpAskResult = typeof BotMcpAskResult.Type;

export const BotMcpPeerAskInput = Schema.Struct({
  targetBot: TrimmedNonEmptyString,
  kind: BotCollaborationKind,
  message: TrimmedNonEmptyString,
  title: Schema.optional(TrimmedNonEmptyString),
  followUpThreadId: Schema.optional(ThreadId),
  callerName: TrimmedNonEmptyString,
  callerEnvironmentId: EnvironmentId,
  callerEnvironmentLabel: Schema.optional(TrimmedNonEmptyString),
  callerBotId: Schema.optional(Schema.NullOr(BotId)),
  callerThreadId: ThreadId,
  callerHopDepth: NonNegativeInt,
  ancestorBotKeys: Schema.Array(Schema.String),
  originTrust: Schema.Literals(["owner", "trusted", "guest"]),
});
export type BotMcpPeerAskInput = typeof BotMcpPeerAskInput.Type;

export const BotMcpPeerAskResult = Schema.Struct({
  ...BotMcpAskResult.fields,
  targetProjectId: ProjectId,
  modelSelection: ModelSelection,
  queued: Schema.optional(Schema.Boolean),
});
export type BotMcpPeerAskResult = typeof BotMcpPeerAskResult.Type;

export const BotProfile = Schema.Struct({
  id: BotId,
  name: TrimmedNonEmptyString,
  avatar: BotAvatar,
  workspaceProjectId: ProjectId,
  allowedProjectIds: Schema.Array(ProjectId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  defaultModelSelection: ModelSelection,
  maxRuntimeMode: RuntimeMode,
  systemPromptPrefix: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  tools: BotToolBinding.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_TOOL_BINDING))),
  dispatchPolicy: BotDispatchPolicy.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_DISPATCH_POLICY)),
  ),
  sessionPolicy: BotSessionPolicy.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_SESSION_POLICY)),
  ),
  quotaPolicy: BotQuotaPolicy.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_QUOTA_POLICY)),
  ),
  enabled: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotProfile = typeof BotProfile.Type;

export const BotSenderTrust = Schema.Literals(["owner", "trusted", "guest"]);
export type BotSenderTrust = typeof BotSenderTrust.Type;

export const BotChatKind = Schema.Literals(["direct", "group", "api"]);
export type BotChatKind = typeof BotChatKind.Type;

export const FeishuChannelConfig = Schema.Struct({
  kind: Schema.Literal("feishu"),
  appId: TrimmedNonEmptyString,
  connectionMode: Schema.Literals(["long_connection", "webhook"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("long_connection" as const)),
  ),
  domain: Schema.Literals(["feishu", "lark"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("feishu" as const)),
  ),
  accessPolicy: Schema.Literals(["pairing_allowlist", "allowlist_only"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("pairing_allowlist" as const)),
  ),
  allowedUserIds: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  allowedChatIds: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  groupRequireMention: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  groupMaxRuntimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("approval-required" as const)),
  ),
  groupContextMessages: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(15)),
  ),
  groupApprovalRouting: Schema.Literals(["owner_dm", "group_card"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("owner_dm" as const)),
  ),
  enableVoiceTranscription: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  mirrorClientTurns: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  busyMessageMode: Schema.Literals(["queue", "steer"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("queue" as const)),
  ),
  hasAppSecret: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  hasEncryptKey: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type FeishuChannelConfig = typeof FeishuChannelConfig.Type;

export const TelegramChannelConfig = Schema.Struct({
  kind: Schema.Literal("telegram"),
  botUsername: Schema.NullOr(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  apiBaseUrl: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  accessPolicy: Schema.Literals(["pairing_allowlist", "allowlist_only"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("pairing_allowlist" as const)),
  ),
  allowedUserIds: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  allowedChatIds: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  groupRequireMention: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  groupMaxRuntimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("approval-required" as const)),
  ),
  groupApprovalRouting: Schema.Literals(["owner_dm", "group_card"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("owner_dm" as const)),
  ),
  mirrorClientTurns: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  busyMessageMode: Schema.Literals(["queue", "steer"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("queue" as const)),
  ),
  hasBotToken: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type TelegramChannelConfig = typeof TelegramChannelConfig.Type;

export const ExternalApiChannelConfig = Schema.Struct({
  kind: Schema.Literal("external_api"),
  enableOpenAiCompat: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  allowSyncWait: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  syncWaitMaxMs: Schema.Int.check(Schema.isBetween({ minimum: 5_000, maximum: 60_000 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(30_000)),
  ),
  maxSyncWaitingConnections: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(8)),
  ),
  tokenPrefix: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type ExternalApiChannelConfig = typeof ExternalApiChannelConfig.Type;

export const BotChannelConfig = Schema.Union([
  FeishuChannelConfig,
  TelegramChannelConfig,
  ExternalApiChannelConfig,
]);
export type BotChannelConfig = typeof BotChannelConfig.Type;

export const BotChannelKind = Schema.Literals(["feishu", "telegram", "external_api"]);
export type BotChannelKind = typeof BotChannelKind.Type;

export const BotChannel = Schema.Struct({
  id: BotChannelId,
  botId: BotId,
  kind: BotChannelKind,
  name: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  config: BotChannelConfig,
  webhookHookId: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotChannel = typeof BotChannel.Type;

export const BotChannelConnectionState = Schema.Literals([
  "disabled",
  "connecting",
  "connected",
  "reconnecting",
  "error",
]);
export type BotChannelConnectionState = typeof BotChannelConnectionState.Type;

export const BotChannelStatus = Schema.Struct({
  channelId: BotChannelId,
  state: BotChannelConnectionState,
  lastConnectedAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  activeBindingCount: NonNegativeInt,
});
export type BotChannelStatus = typeof BotChannelStatus.Type;

export const BotSessionBinding = Schema.Struct({
  id: BotBindingId,
  botId: BotId,
  channelId: BotChannelId,
  conversationKey: TrimmedNonEmptyString,
  threadId: ThreadId,
  chatKind: BotChatKind,
  displayLabel: Schema.NullOr(Schema.String),
  overrideProjectId: Schema.NullOr(ProjectId),
  overrideEnvironmentId: Schema.NullOr(EnvironmentId),
  overrideModelSelection: Schema.NullOr(ModelSelection),
  overrideRuntimeMode: Schema.NullOr(RuntimeMode),
  mirrorClientTurns: Schema.Boolean,
  turnCount: NonNegativeInt,
  lastActiveAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type BotSessionBinding = typeof BotSessionBinding.Type;

export const BotPairingStatus = Schema.Literals(["pending", "approved", "rejected", "expired"]);
export type BotPairingStatus = typeof BotPairingStatus.Type;

export const BotPairingRequest = Schema.Struct({
  id: BotPairingId,
  channelId: BotChannelId,
  code: TrimmedNonEmptyString,
  targetKind: Schema.Literals(["user", "chat"]),
  externalId: TrimmedNonEmptyString,
  displayName: Schema.NullOr(Schema.String),
  status: BotPairingStatus,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
});
export type BotPairingRequest = typeof BotPairingRequest.Type;

export const BotEscalationStatus = Schema.Literals(["pending", "approved", "rejected", "expired"]);
export type BotEscalationStatus = typeof BotEscalationStatus.Type;

export const BotEscalationRequest = Schema.Struct({
  id: BotEscalationId,
  botId: BotId,
  channelId: BotChannelId,
  rootThreadId: ThreadId,
  targetProjectId: ProjectId,
  targetEnvironmentId: Schema.NullOr(EnvironmentId),
  requestedRuntimeMode: RuntimeMode,
  summary: TrimmedNonEmptyString,
  status: BotEscalationStatus,
  launchedThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
});
export type BotEscalationRequest = typeof BotEscalationRequest.Type;

export const BotDeliveryCardStatus = Schema.Literals([
  "none",
  "streaming",
  "done",
  "interrupted",
  "failed",
]);
export type BotDeliveryCardStatus = typeof BotDeliveryCardStatus.Type;

export const BotDeliveryOutcome = Schema.Literals([
  "accepted",
  "coalesced",
  "command",
  "pairing_sent",
  "denied",
  "rate_limited",
  "ignored",
  "error",
]);
export type BotDeliveryOutcome = typeof BotDeliveryOutcome.Type;

export const BotDeliveryRecord = Schema.Struct({
  id: BotDeliveryId,
  channelId: BotChannelId,
  eventId: Schema.NullOr(Schema.String),
  messageId: Schema.NullOr(Schema.String),
  conversationKey: Schema.NullOr(Schema.String),
  senderLabel: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  replyMessageId: Schema.NullOr(Schema.String),
  cardStatus: BotDeliveryCardStatus,
  outcome: BotDeliveryOutcome,
  errorCode: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotDeliveryRecord = typeof BotDeliveryRecord.Type;

export const BotRoom = Schema.Struct({
  id: BotRoomId,
  name: TrimmedNonEmptyString,
  memberBotIds: Schema.Array(BotId),
  defaultBotId: Schema.NullOr(BotId),
  groupSoul: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  maxRelayHops: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotRoom = typeof BotRoom.Type;

export const BotRoomMessageSenderKind = Schema.Literals(["user", "bot", "system"]);
export type BotRoomMessageSenderKind = typeof BotRoomMessageSenderKind.Type;

export const BotRoomMessageStatus = Schema.Literals(["pending", "running", "completed", "failed"]);
export type BotRoomMessageStatus = typeof BotRoomMessageStatus.Type;

export const BotRoomMessage = Schema.Struct({
  id: BotRoomMessageId,
  roomId: BotRoomId,
  senderKind: BotRoomMessageSenderKind,
  senderBotId: Schema.NullOr(BotId),
  senderLabel: TrimmedNonEmptyString,
  text: Schema.String,
  dispatchedThreadId: Schema.NullOr(ThreadId),
  status: BotRoomMessageStatus,
  hopDepth: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotRoomMessage = typeof BotRoomMessage.Type;

export const BotSnapshot = Schema.Struct({
  profiles: Schema.Array(
    Schema.Struct({ ...BotProfile.fields, mainThreadId: Schema.optionalKey(ThreadId) }),
  ),
  channels: Schema.Array(BotChannel),
  statuses: Schema.Array(BotChannelStatus),
  bindings: Schema.Array(BotSessionBinding),
  pendingPairings: Schema.Array(BotPairingRequest),
  pendingEscalations: Schema.Array(BotEscalationRequest),
  dispatchedThreads: Schema.Array(BotDispatchedThreadSummary).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  rooms: Schema.Array(BotRoom).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type BotSnapshot = typeof BotSnapshot.Type;

export const BotSubscribeInput = Schema.Struct({});
export type BotSubscribeInput = typeof BotSubscribeInput.Type;

export const BotUpsertProfileInput = Schema.Struct({
  id: Schema.optional(BotId),
  name: TrimmedNonEmptyString,
  avatar: Schema.optional(BotAvatar),
  allowedProjectIds: Schema.optional(Schema.Array(ProjectId)),
  defaultModelSelection: ModelSelection,
  maxRuntimeMode: RuntimeMode,
  systemPromptPrefix: Schema.optional(Schema.NullOr(Schema.String)),
  tools: Schema.optional(BotToolBinding),
  dispatchPolicy: Schema.optional(BotDispatchPolicy),
  sessionPolicy: Schema.optional(BotSessionPolicy),
  quotaPolicy: Schema.optional(BotQuotaPolicy),
  enabled: Schema.optional(Schema.Boolean),
});
export type BotUpsertProfileInput = typeof BotUpsertProfileInput.Type;

export const BotUpsertProfileResult = Schema.Struct({
  profile: BotProfile,
});
export type BotUpsertProfileResult = typeof BotUpsertProfileResult.Type;

export const BotDeleteProfileInput = Schema.Struct({
  id: BotId,
});
export type BotDeleteProfileInput = typeof BotDeleteProfileInput.Type;

export const BotDeleteProfileResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotDeleteProfileResult = typeof BotDeleteProfileResult.Type;

export const FeishuChannelSecretsInput = Schema.Struct({
  appSecret: Schema.optional(TrimmedNonEmptyString),
  encryptKey: Schema.optional(Schema.NullOr(Schema.String)),
  verificationToken: Schema.optional(Schema.NullOr(Schema.String)),
});
export type FeishuChannelSecretsInput = typeof FeishuChannelSecretsInput.Type;

export const TelegramChannelSecretsInput = Schema.Struct({
  botToken: Schema.optional(TrimmedNonEmptyString),
});
export type TelegramChannelSecretsInput = typeof TelegramChannelSecretsInput.Type;

export const BotUpsertChannelInput = Schema.Struct({
  id: Schema.optional(BotChannelId),
  botId: BotId,
  name: TrimmedNonEmptyString,
  enabled: Schema.optional(Schema.Boolean),
  config: BotChannelConfig,
  feishuSecrets: Schema.optional(FeishuChannelSecretsInput),
  telegramSecrets: Schema.optional(TelegramChannelSecretsInput),
});
export type BotUpsertChannelInput = typeof BotUpsertChannelInput.Type;

export const BotUpsertChannelResult = Schema.Struct({
  channel: BotChannel,
});
export type BotUpsertChannelResult = typeof BotUpsertChannelResult.Type;

export const BotDeleteChannelInput = Schema.Struct({
  id: BotChannelId,
});
export type BotDeleteChannelInput = typeof BotDeleteChannelInput.Type;

export const BotDeleteChannelResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotDeleteChannelResult = typeof BotDeleteChannelResult.Type;

export const BotSetChannelEnabledInput = Schema.Struct({
  id: BotChannelId,
  enabled: Schema.Boolean,
});
export type BotSetChannelEnabledInput = typeof BotSetChannelEnabledInput.Type;

export const BotTestChannelInput = Schema.Struct({
  id: BotChannelId,
});
export type BotTestChannelInput = typeof BotTestChannelInput.Type;

export const BotTestChannelResult = Schema.Struct({
  ok: Schema.Boolean,
  detail: Schema.String,
});
export type BotTestChannelResult = typeof BotTestChannelResult.Type;

export const BotResolvePairingInput = Schema.Struct({
  id: BotPairingId,
  decision: Schema.Literals(["approve", "reject"]),
});
export type BotResolvePairingInput = typeof BotResolvePairingInput.Type;

export const BotResolvePairingResult = Schema.Struct({
  pairing: BotPairingRequest,
});
export type BotResolvePairingResult = typeof BotResolvePairingResult.Type;

export const BotResolveEscalationInput = Schema.Struct({
  id: BotEscalationId,
  decision: Schema.Literals(["approve", "reject"]),
});
export type BotResolveEscalationInput = typeof BotResolveEscalationInput.Type;

export const BotResolveEscalationResult = Schema.Struct({
  escalation: BotEscalationRequest,
});
export type BotResolveEscalationResult = typeof BotResolveEscalationResult.Type;

export const BotListDeliveriesInput = Schema.Struct({
  channelId: BotChannelId,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type BotListDeliveriesInput = typeof BotListDeliveriesInput.Type;

export const BotListDeliveriesResult = Schema.Struct({
  deliveries: Schema.Array(BotDeliveryRecord),
});
export type BotListDeliveriesResult = typeof BotListDeliveriesResult.Type;

export const BotUnbindSessionInput = Schema.Struct({
  bindingId: BotBindingId,
});
export type BotUnbindSessionInput = typeof BotUnbindSessionInput.Type;

export const BotUnbindSessionResult = Schema.Struct({
  unbound: Schema.Boolean,
});
export type BotUnbindSessionResult = typeof BotUnbindSessionResult.Type;

export const BotSetMirroringInput = Schema.Struct({
  bindingId: BotBindingId,
  mirrorClientTurns: Schema.Boolean,
});
export type BotSetMirroringInput = typeof BotSetMirroringInput.Type;

export const BotSetMirroringResult = Schema.Struct({
  binding: BotSessionBinding,
});
export type BotSetMirroringResult = typeof BotSetMirroringResult.Type;

export const BotRotateExternalTokenInput = Schema.Struct({
  channelId: BotChannelId,
});
export type BotRotateExternalTokenInput = typeof BotRotateExternalTokenInput.Type;

export const BotRotateExternalTokenResult = Schema.Struct({
  channel: BotChannel,
  token: TrimmedNonEmptyString,
});
export type BotRotateExternalTokenResult = typeof BotRotateExternalTokenResult.Type;

export const BotOpenMainThreadInput = Schema.Struct({
  botId: BotId,
  forceNew: Schema.optional(Schema.Boolean),
});
export type BotOpenMainThreadInput = typeof BotOpenMainThreadInput.Type;

export const BotOpenMainThreadResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
});
export type BotOpenMainThreadResult = typeof BotOpenMainThreadResult.Type;

export const BotUpsertRoomInput = Schema.Struct({
  id: Schema.optional(BotRoomId),
  name: TrimmedNonEmptyString,
  memberBotIds: Schema.Array(BotId),
  defaultBotId: Schema.optional(Schema.NullOr(BotId)),
  groupSoul: Schema.optional(Schema.NullOr(Schema.String)),
  maxRelayHops: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 }))),
});
export type BotUpsertRoomInput = typeof BotUpsertRoomInput.Type;

export const BotUpsertRoomResult = Schema.Struct({
  room: BotRoom,
});
export type BotUpsertRoomResult = typeof BotUpsertRoomResult.Type;

export const BotDeleteRoomInput = Schema.Struct({
  id: BotRoomId,
});
export type BotDeleteRoomInput = typeof BotDeleteRoomInput.Type;

export const BotDeleteRoomResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotDeleteRoomResult = typeof BotDeleteRoomResult.Type;

export const BotListRoomMessagesInput = Schema.Struct({
  roomId: BotRoomId,
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type BotListRoomMessagesInput = typeof BotListRoomMessagesInput.Type;

export const BotListRoomMessagesResult = Schema.Struct({
  messages: Schema.Array(BotRoomMessage),
});
export type BotListRoomMessagesResult = typeof BotListRoomMessagesResult.Type;

export const BotSendRoomMessageInput = Schema.Struct({
  roomId: BotRoomId,
  text: TrimmedNonEmptyString,
});
export type BotSendRoomMessageInput = typeof BotSendRoomMessageInput.Type;

export const BotSendRoomMessageResult = Schema.Struct({
  message: BotRoomMessage,
  triggeredBotIds: Schema.Array(BotId),
  triggeredMessages: Schema.Array(BotRoomMessage).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type BotSendRoomMessageResult = typeof BotSendRoomMessageResult.Type;

export const BotSha256Hex = TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{64}$/));
export type BotSha256Hex = typeof BotSha256Hex.Type;

export const BotWorkspaceFileKind = Schema.Literals([
  "soul",
  "identity",
  "memory",
  "preferences",
  "topic",
]);
export type BotWorkspaceFileKind = typeof BotWorkspaceFileKind.Type;

export const BotWorkspaceFile = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  kind: BotWorkspaceFileKind,
  content: Schema.String,
  sha256: BotSha256Hex,
  updatedAt: IsoDateTime,
});
export type BotWorkspaceFile = typeof BotWorkspaceFile.Type;

export const BotListWorkspaceFilesInput = Schema.Struct({
  botId: BotId,
});
export type BotListWorkspaceFilesInput = typeof BotListWorkspaceFilesInput.Type;

export const BotListWorkspaceFilesResult = Schema.Struct({
  files: Schema.Array(BotWorkspaceFile),
});
export type BotListWorkspaceFilesResult = typeof BotListWorkspaceFilesResult.Type;

export const BotReadWorkspaceFileInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
});
export type BotReadWorkspaceFileInput = typeof BotReadWorkspaceFileInput.Type;

export const BotReadWorkspaceFileResult = Schema.Struct({
  file: Schema.NullOr(BotWorkspaceFile),
});
export type BotReadWorkspaceFileResult = typeof BotReadWorkspaceFileResult.Type;

export const BotWriteWorkspaceFileInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
  content: Schema.String,
  expectedSha256: Schema.optional(Schema.NullOr(BotSha256Hex)),
});
export type BotWriteWorkspaceFileInput = typeof BotWriteWorkspaceFileInput.Type;

export const BotWriteWorkspaceFileResult = Schema.Struct({
  file: BotWorkspaceFile,
});
export type BotWriteWorkspaceFileResult = typeof BotWriteWorkspaceFileResult.Type;

export const BotDeleteWorkspaceFileInput = Schema.Struct({
  botId: BotId,
  relativePath: TrimmedNonEmptyString,
});
export type BotDeleteWorkspaceFileInput = typeof BotDeleteWorkspaceFileInput.Type;

export const BotDeleteWorkspaceFileResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type BotDeleteWorkspaceFileResult = typeof BotDeleteWorkspaceFileResult.Type;

export const BotMcpCreateResult = Schema.Struct({
  botId: BotId,
  name: TrimmedNonEmptyString,
  workspaceProjectId: ProjectId,
  mainThreadId: ThreadId,
  link: Schema.String,
});
export type BotMcpCreateResult = typeof BotMcpCreateResult.Type;

export const BotMcpUpdateResult = Schema.Struct({
  botId: BotId,
  name: TrimmedNonEmptyString,
  workspaceProjectId: ProjectId,
});
export type BotMcpUpdateResult = typeof BotMcpUpdateResult.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  code: Schema.Literals([
    "not_found",
    "validation",
    "conflict",
    "blocked_by_policy",
    "secret_missing",
    "channel_error",
    "internal",
  ]),
  message: Schema.String,
}) {}
