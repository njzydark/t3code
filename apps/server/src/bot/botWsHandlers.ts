import {
  BOT_WS_METHODS,
  type BotDeleteChannelInput,
  type BotDeleteProfileInput,
  type BotDeleteRoomInput,
  type BotDeleteWorkspaceFileInput,
  type BotListDeliveriesInput,
  type BotListRoomMessagesInput,
  type BotListWorkspaceFilesInput,
  type BotOpenMainThreadInput,
  type BotReadWorkspaceFileInput,
  type BotResolveEscalationInput,
  type BotResolvePairingInput,
  type BotRotateExternalTokenInput,
  type BotSendRoomMessageInput,
  type BotSetChannelEnabledInput,
  type BotSetMirroringInput,
  type BotSubscribeInput,
  type BotTestChannelInput,
  type BotUnbindSessionInput,
  type BotUpsertChannelInput,
  type BotUpsertProfileInput,
  type BotUpsertRoomInput,
  type BotWriteWorkspaceFileInput,
} from "@t3tools/contracts";
import type * as BotService from "./BotService.ts";

export function makeBotWsHandlers(bots: BotService.BotServiceShape) {
  return {
    [BOT_WS_METHODS.botsSubscribe]: (_input: BotSubscribeInput) => bots.subscribe(),
    [BOT_WS_METHODS.botsUpsertProfile]: (input: BotUpsertProfileInput) => bots.upsertProfile(input),
    [BOT_WS_METHODS.botsDeleteProfile]: (input: BotDeleteProfileInput) => bots.deleteProfile(input),
    [BOT_WS_METHODS.botsUpsertChannel]: (input: BotUpsertChannelInput) => bots.upsertChannel(input),
    [BOT_WS_METHODS.botsDeleteChannel]: (input: BotDeleteChannelInput) => bots.deleteChannel(input),
    [BOT_WS_METHODS.botsSetChannelEnabled]: (input: BotSetChannelEnabledInput) =>
      bots.setChannelEnabled(input),
    [BOT_WS_METHODS.botsTestChannel]: (input: BotTestChannelInput) => bots.testChannel(input),
    [BOT_WS_METHODS.botsResolvePairing]: (input: BotResolvePairingInput) =>
      bots.resolvePairing(input),
    [BOT_WS_METHODS.botsResolveEscalation]: (input: BotResolveEscalationInput) =>
      bots.resolveEscalation(input),
    [BOT_WS_METHODS.botsListDeliveries]: (input: BotListDeliveriesInput) =>
      bots.listDeliveries(input),
    [BOT_WS_METHODS.botsUnbindSession]: (input: BotUnbindSessionInput) => bots.unbindSession(input),
    [BOT_WS_METHODS.botsSetMirroring]: (input: BotSetMirroringInput) => bots.setMirroring(input),
    [BOT_WS_METHODS.botsRotateExternalToken]: (input: BotRotateExternalTokenInput) =>
      bots.rotateExternalToken(input),
    [BOT_WS_METHODS.botsOpenMainThread]: (input: BotOpenMainThreadInput) =>
      bots.openMainThread(input),
    [BOT_WS_METHODS.botsUpsertRoom]: (input: BotUpsertRoomInput) => bots.upsertRoom(input),
    [BOT_WS_METHODS.botsDeleteRoom]: (input: BotDeleteRoomInput) => bots.deleteRoom(input),
    [BOT_WS_METHODS.botsListRoomMessages]: (input: BotListRoomMessagesInput) =>
      bots.listRoomMessages(input),
    [BOT_WS_METHODS.botsSendRoomMessage]: (input: BotSendRoomMessageInput) =>
      bots.sendRoomMessage(input),
    [BOT_WS_METHODS.botsListWorkspaceFiles]: (input: BotListWorkspaceFilesInput) =>
      bots.listWorkspaceFiles(input),
    [BOT_WS_METHODS.botsReadWorkspaceFile]: (input: BotReadWorkspaceFileInput) =>
      bots.readWorkspaceFile(input),
    [BOT_WS_METHODS.botsWriteWorkspaceFile]: (input: BotWriteWorkspaceFileInput) =>
      bots.writeWorkspaceFile(input),
    [BOT_WS_METHODS.botsDeleteWorkspaceFile]: (input: BotDeleteWorkspaceFileInput) =>
      bots.deleteWorkspaceFile(input),
  };
}
