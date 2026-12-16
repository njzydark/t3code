import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  type AuthEnvironmentScope,
} from "./auth.ts";
import {
  BotDeleteChannelInput,
  BotDeleteChannelResult,
  BotDeleteProfileInput,
  BotDeleteProfileResult,
  BotDeleteRoomInput,
  BotDeleteRoomResult,
  BotDeleteWorkspaceFileInput,
  BotDeleteWorkspaceFileResult,
  BotError,
  BotListDeliveriesInput,
  BotListDeliveriesResult,
  BotListRoomMessagesInput,
  BotListRoomMessagesResult,
  BotListWorkspaceFilesInput,
  BotListWorkspaceFilesResult,
  BotOpenMainThreadInput,
  BotOpenMainThreadResult,
  BotReadWorkspaceFileInput,
  BotReadWorkspaceFileResult,
  BotResolveEscalationInput,
  BotResolveEscalationResult,
  BotResolvePairingInput,
  BotResolvePairingResult,
  BotRotateExternalTokenInput,
  BotRotateExternalTokenResult,
  BotSendRoomMessageInput,
  BotSendRoomMessageResult,
  BotSetChannelEnabledInput,
  BotSetMirroringInput,
  BotSetMirroringResult,
  BotSnapshot,
  BotSubscribeInput,
  BotTestChannelInput,
  BotTestChannelResult,
  BotUnbindSessionInput,
  BotUnbindSessionResult,
  BotUpsertChannelInput,
  BotUpsertChannelResult,
  BotUpsertProfileInput,
  BotUpsertProfileResult,
  BotUpsertRoomInput,
  BotUpsertRoomResult,
  BotWriteWorkspaceFileInput,
  BotWriteWorkspaceFileResult,
} from "./bot.ts";

export const BOT_WS_METHODS = {
  botsSubscribe: "bots.subscribe",
  botsUpsertProfile: "bots.upsertProfile",
  botsDeleteProfile: "bots.deleteProfile",
  botsUpsertChannel: "bots.upsertChannel",
  botsDeleteChannel: "bots.deleteChannel",
  botsSetChannelEnabled: "bots.setChannelEnabled",
  botsTestChannel: "bots.testChannel",
  botsResolvePairing: "bots.resolvePairing",
  botsResolveEscalation: "bots.resolveEscalation",
  botsListDeliveries: "bots.listDeliveries",
  botsUnbindSession: "bots.unbindSession",
  botsSetMirroring: "bots.setMirroring",
  botsRotateExternalToken: "bots.rotateExternalToken",
  botsOpenMainThread: "bots.openMainThread",
  botsUpsertRoom: "bots.upsertRoom",
  botsDeleteRoom: "bots.deleteRoom",
  botsListRoomMessages: "bots.listRoomMessages",
  botsSendRoomMessage: "bots.sendRoomMessage",
  botsListWorkspaceFiles: "bots.listWorkspaceFiles",
  botsReadWorkspaceFile: "bots.readWorkspaceFile",
  botsWriteWorkspaceFile: "bots.writeWorkspaceFile",
  botsDeleteWorkspaceFile: "bots.deleteWorkspaceFile",
} as const;

const BotRpcError = Schema.Union([BotError, EnvironmentAuthorizationError]);

const WsBotsSubscribeRpc = Rpc.make(BOT_WS_METHODS.botsSubscribe, {
  payload: BotSubscribeInput,
  success: BotSnapshot,
  error: BotRpcError,
  stream: true,
});

const WsBotsUpsertProfileRpc = Rpc.make(BOT_WS_METHODS.botsUpsertProfile, {
  payload: BotUpsertProfileInput,
  success: BotUpsertProfileResult,
  error: BotRpcError,
});

const WsBotsDeleteProfileRpc = Rpc.make(BOT_WS_METHODS.botsDeleteProfile, {
  payload: BotDeleteProfileInput,
  success: BotDeleteProfileResult,
  error: BotRpcError,
});

const WsBotsUpsertChannelRpc = Rpc.make(BOT_WS_METHODS.botsUpsertChannel, {
  payload: BotUpsertChannelInput,
  success: BotUpsertChannelResult,
  error: BotRpcError,
});

const WsBotsDeleteChannelRpc = Rpc.make(BOT_WS_METHODS.botsDeleteChannel, {
  payload: BotDeleteChannelInput,
  success: BotDeleteChannelResult,
  error: BotRpcError,
});

const WsBotsSetChannelEnabledRpc = Rpc.make(BOT_WS_METHODS.botsSetChannelEnabled, {
  payload: BotSetChannelEnabledInput,
  success: BotUpsertChannelResult,
  error: BotRpcError,
});

const WsBotsTestChannelRpc = Rpc.make(BOT_WS_METHODS.botsTestChannel, {
  payload: BotTestChannelInput,
  success: BotTestChannelResult,
  error: BotRpcError,
});

const WsBotsResolvePairingRpc = Rpc.make(BOT_WS_METHODS.botsResolvePairing, {
  payload: BotResolvePairingInput,
  success: BotResolvePairingResult,
  error: BotRpcError,
});

const WsBotsResolveEscalationRpc = Rpc.make(BOT_WS_METHODS.botsResolveEscalation, {
  payload: BotResolveEscalationInput,
  success: BotResolveEscalationResult,
  error: BotRpcError,
});

const WsBotsListDeliveriesRpc = Rpc.make(BOT_WS_METHODS.botsListDeliveries, {
  payload: BotListDeliveriesInput,
  success: BotListDeliveriesResult,
  error: BotRpcError,
});

const WsBotsUnbindSessionRpc = Rpc.make(BOT_WS_METHODS.botsUnbindSession, {
  payload: BotUnbindSessionInput,
  success: BotUnbindSessionResult,
  error: BotRpcError,
});

const WsBotsSetMirroringRpc = Rpc.make(BOT_WS_METHODS.botsSetMirroring, {
  payload: BotSetMirroringInput,
  success: BotSetMirroringResult,
  error: BotRpcError,
});

const WsBotsRotateExternalTokenRpc = Rpc.make(BOT_WS_METHODS.botsRotateExternalToken, {
  payload: BotRotateExternalTokenInput,
  success: BotRotateExternalTokenResult,
  error: BotRpcError,
});

const WsBotsOpenMainThreadRpc = Rpc.make(BOT_WS_METHODS.botsOpenMainThread, {
  payload: BotOpenMainThreadInput,
  success: BotOpenMainThreadResult,
  error: BotRpcError,
});

const WsBotsUpsertRoomRpc = Rpc.make(BOT_WS_METHODS.botsUpsertRoom, {
  payload: BotUpsertRoomInput,
  success: BotUpsertRoomResult,
  error: BotRpcError,
});

const WsBotsDeleteRoomRpc = Rpc.make(BOT_WS_METHODS.botsDeleteRoom, {
  payload: BotDeleteRoomInput,
  success: BotDeleteRoomResult,
  error: BotRpcError,
});

const WsBotsListRoomMessagesRpc = Rpc.make(BOT_WS_METHODS.botsListRoomMessages, {
  payload: BotListRoomMessagesInput,
  success: BotListRoomMessagesResult,
  error: BotRpcError,
});

const WsBotsSendRoomMessageRpc = Rpc.make(BOT_WS_METHODS.botsSendRoomMessage, {
  payload: BotSendRoomMessageInput,
  success: BotSendRoomMessageResult,
  error: BotRpcError,
});

const WsBotsListWorkspaceFilesRpc = Rpc.make(BOT_WS_METHODS.botsListWorkspaceFiles, {
  payload: BotListWorkspaceFilesInput,
  success: BotListWorkspaceFilesResult,
  error: BotRpcError,
});

const WsBotsReadWorkspaceFileRpc = Rpc.make(BOT_WS_METHODS.botsReadWorkspaceFile, {
  payload: BotReadWorkspaceFileInput,
  success: BotReadWorkspaceFileResult,
  error: BotRpcError,
});

const WsBotsWriteWorkspaceFileRpc = Rpc.make(BOT_WS_METHODS.botsWriteWorkspaceFile, {
  payload: BotWriteWorkspaceFileInput,
  success: BotWriteWorkspaceFileResult,
  error: BotRpcError,
});

const WsBotsDeleteWorkspaceFileRpc = Rpc.make(BOT_WS_METHODS.botsDeleteWorkspaceFile, {
  payload: BotDeleteWorkspaceFileInput,
  success: BotDeleteWorkspaceFileResult,
  error: BotRpcError,
});

export const BotWsRpcs = [
  WsBotsSubscribeRpc,
  WsBotsUpsertProfileRpc,
  WsBotsDeleteProfileRpc,
  WsBotsUpsertChannelRpc,
  WsBotsDeleteChannelRpc,
  WsBotsSetChannelEnabledRpc,
  WsBotsTestChannelRpc,
  WsBotsResolvePairingRpc,
  WsBotsResolveEscalationRpc,
  WsBotsListDeliveriesRpc,
  WsBotsUnbindSessionRpc,
  WsBotsSetMirroringRpc,
  WsBotsRotateExternalTokenRpc,
  WsBotsOpenMainThreadRpc,
  WsBotsUpsertRoomRpc,
  WsBotsDeleteRoomRpc,
  WsBotsListRoomMessagesRpc,
  WsBotsSendRoomMessageRpc,
  WsBotsListWorkspaceFilesRpc,
  WsBotsReadWorkspaceFileRpc,
  WsBotsWriteWorkspaceFileRpc,
  WsBotsDeleteWorkspaceFileRpc,
] as const;

export const BOT_CLIENT_GUARDED_RPC_SCOPES = {
  [BOT_WS_METHODS.botsUpsertProfile]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsDeleteProfile]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsUpsertChannel]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsDeleteChannel]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsSetChannelEnabled]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsTestChannel]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsResolvePairing]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsResolveEscalation]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsUnbindSession]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsSetMirroring]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsRotateExternalToken]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsOpenMainThread]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsUpsertRoom]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsDeleteRoom]: AuthSettingsWriteScope,
  [BOT_WS_METHODS.botsSendRoomMessage]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsWriteWorkspaceFile]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsDeleteWorkspaceFile]: AuthOrchestrationOperateScope,
} as const;

export const BOT_SERVER_RPC_SCOPES = {
  [BOT_WS_METHODS.botsSubscribe]: AuthOrchestrationReadScope,
  [BOT_WS_METHODS.botsListDeliveries]: AuthOrchestrationOperateScope,
  [BOT_WS_METHODS.botsListRoomMessages]: AuthOrchestrationReadScope,
  [BOT_WS_METHODS.botsListWorkspaceFiles]: AuthOrchestrationReadScope,
  [BOT_WS_METHODS.botsReadWorkspaceFile]: AuthOrchestrationReadScope,
} as const;

export const BOT_RPC_AGGREGATES = {
  [BOT_WS_METHODS.botsSubscribe]: "bots",
  [BOT_WS_METHODS.botsUpsertProfile]: "bots",
  [BOT_WS_METHODS.botsDeleteProfile]: "bots",
  [BOT_WS_METHODS.botsUpsertChannel]: "bots",
  [BOT_WS_METHODS.botsDeleteChannel]: "bots",
  [BOT_WS_METHODS.botsSetChannelEnabled]: "bots",
  [BOT_WS_METHODS.botsTestChannel]: "bots",
  [BOT_WS_METHODS.botsResolvePairing]: "bots",
  [BOT_WS_METHODS.botsResolveEscalation]: "bots",
  [BOT_WS_METHODS.botsListDeliveries]: "bots",
  [BOT_WS_METHODS.botsUnbindSession]: "bots",
  [BOT_WS_METHODS.botsSetMirroring]: "bots",
  [BOT_WS_METHODS.botsRotateExternalToken]: "bots",
  [BOT_WS_METHODS.botsOpenMainThread]: "bots",
  [BOT_WS_METHODS.botsUpsertRoom]: "bots",
  [BOT_WS_METHODS.botsDeleteRoom]: "bots",
  [BOT_WS_METHODS.botsListRoomMessages]: "bots",
  [BOT_WS_METHODS.botsSendRoomMessage]: "bots",
  [BOT_WS_METHODS.botsListWorkspaceFiles]: "bots",
  [BOT_WS_METHODS.botsReadWorkspaceFile]: "bots",
  [BOT_WS_METHODS.botsWriteWorkspaceFile]: "bots",
  [BOT_WS_METHODS.botsDeleteWorkspaceFile]: "bots",
} as const;

const DUAL_SCOPE_BOT_METHODS: ReadonlySet<string> = new Set([
  BOT_WS_METHODS.botsUpsertProfile,
  BOT_WS_METHODS.botsDeleteProfile,
  BOT_WS_METHODS.botsUpsertChannel,
  BOT_WS_METHODS.botsDeleteChannel,
  BOT_WS_METHODS.botsResolvePairing,
  BOT_WS_METHODS.botsRotateExternalToken,
  BOT_WS_METHODS.botsUpsertRoom,
  BOT_WS_METHODS.botsDeleteRoom,
]);

export function botClientRpcRequiredScopes(
  method: string,
): readonly AuthEnvironmentScope[] | undefined {
  if (DUAL_SCOPE_BOT_METHODS.has(method)) {
    return [AuthSettingsWriteScope, AuthOrchestrationOperateScope];
  }
  return undefined;
}
