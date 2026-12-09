import {
  AuthOrchestrationReadScope,
  type BotChannel,
  type BotChannelId,
  type BotChannelStatus,
  type BotDispatchedThreadSummary,
  type BotEscalationRequest,
  type BotId,
  type BotPairingRequest,
  type BotProfile,
  type BotRoom,
  type BotSessionBinding,
  type EnvironmentId,
  type ThreadId,
  WS_METHODS,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export interface ScopedBotProfile {
  readonly environmentId: EnvironmentId;
  readonly profile: BotProfile;
  readonly channels: ReadonlyArray<{
    readonly channel: BotChannel;
    readonly status: BotChannelStatus | null;
  }>;
  readonly bindings: ReadonlyArray<BotSessionBinding>;
  readonly dispatchedThreads: ReadonlyArray<BotDispatchedThreadSummary>;
  readonly pendingPairings: ReadonlyArray<BotPairingRequest>;
  readonly pendingEscalations: ReadonlyArray<BotEscalationRequest>;
}

export interface BotThreadBadge {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly channelId: BotChannelId;
  readonly channelName: string;
  readonly channelKind: BotChannel["kind"];
  readonly binding: BotSessionBinding;
  readonly status: BotChannelStatus | null;
}

export interface ScopedBotRoom {
  readonly environmentId: EnvironmentId;
  readonly room: BotRoom;
  readonly members: ReadonlyArray<BotProfile>;
}

export interface AggregatedBotState {
  readonly bots: ReadonlyArray<ScopedBotProfile>;
  readonly rooms: ReadonlyArray<ScopedBotRoom>;
  readonly pendingPairings: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly pairing: BotPairingRequest;
    readonly channelName: string;
  }>;
  readonly pendingEscalations: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly escalation: BotEscalationRequest;
    readonly botName: string;
  }>;
  readonly workspaceProjectKeys: ReadonlySet<string>;
  readonly threadBadges: ReadonlyMap<string, BotThreadBadge>;
  readonly attentionCount: number;
}

export function botScopedKey(environmentId: EnvironmentId, id: string): string {
  return `${environmentId}::${id}`;
}

export function createBotAtoms<R, E>(input: {
  readonly runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>;
  readonly catalog: Atom.Atom<{
    readonly entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>;
  }>;
}) {
  const snapshot = createEnvironmentRpcSubscriptionAtomFamily(input.runtime, {
    label: "bots:snapshot",
    tag: WS_METHODS.botsSubscribe,
    idleTtlMs: 0,
  });

  const sessions = createEnvironmentSessionAtoms(input.runtime);

  const aggregated = Atom.make<AggregatedBotState>((get) => {
    const bots: Array<ScopedBotProfile> = [];
    const rooms: Array<ScopedBotRoom> = [];
    const pendingPairings: Array<{
      readonly environmentId: EnvironmentId;
      readonly pairing: BotPairingRequest;
      readonly channelName: string;
    }> = [];
    const pendingEscalations: Array<{
      readonly environmentId: EnvironmentId;
      readonly escalation: BotEscalationRequest;
      readonly botName: string;
    }> = [];
    const workspaceProjectKeys = new Set<string>();
    const threadBadges = new Map<string, BotThreadBadge>();

    for (const [environmentId, entry] of get(input.catalog).entries) {
      if (!entry.enabled) continue;
      const session = get(sessions.sessionStateAtom(environmentId));
      if (
        !AsyncResult.isSuccess(session) ||
        !sessionGrantsScope(session.value, AuthOrchestrationReadScope)
      ) {
        continue;
      }
      const result = get(snapshot({ environmentId, input: {} }));
      if (!AsyncResult.isSuccess(result)) continue;
      const data = result.value;

      const statusByChannel = new Map<BotChannelId, BotChannelStatus>();
      for (const s of data.statuses) {
        statusByChannel.set(s.channelId, s);
      }
      const channelById = new Map<BotChannelId, BotChannel>();
      for (const ch of data.channels) {
        channelById.set(ch.id, ch);
      }
      const profileById = new Map<BotId, BotProfile>();
      for (const profile of data.profiles) {
        profileById.set(profile.id, profile);
        workspaceProjectKeys.add(botScopedKey(environmentId, profile.workspaceProjectId));
      }

      for (const p of data.pendingPairings) {
        pendingPairings.push({
          environmentId,
          pairing: p,
          channelName: channelById.get(p.channelId)?.name ?? p.channelId,
        });
      }
      for (const esc of data.pendingEscalations) {
        pendingEscalations.push({
          environmentId,
          escalation: esc,
          botName: profileById.get(esc.botId)?.name ?? esc.botId,
        });
      }

      for (const b of data.bindings) {
        const ch = channelById.get(b.channelId);
        const prof = profileById.get(b.botId);
        if (!ch || !prof) continue;
        threadBadges.set(botScopedKey(environmentId, b.threadId), {
          environmentId,
          botId: prof.id,
          botName: prof.name,
          channelId: ch.id,
          channelName: ch.name,
          channelKind: ch.kind,
          binding: b,
          status: statusByChannel.get(ch.id) ?? null,
        });
      }

      for (const profile of data.profiles) {
        const ownChannels = data.channels
          .filter((ch) => ch.botId === profile.id)
          .map((channel) => ({ channel, status: statusByChannel.get(channel.id) ?? null }));
        const ownChannelIds = new Set(ownChannels.map((item) => item.channel.id));
        bots.push({
          environmentId,
          profile,
          channels: ownChannels,
          bindings: data.bindings.filter((b) => b.botId === profile.id),
          dispatchedThreads: data.dispatchedThreads.filter((d) => d.botId === profile.id),
          pendingPairings: data.pendingPairings.filter((p) => ownChannelIds.has(p.channelId)),
          pendingEscalations: data.pendingEscalations.filter((e) => e.botId === profile.id),
        });
      }

      for (const room of data.rooms) {
        const members = room.memberBotIds
          .map((id) => profileById.get(id))
          .filter((entry): entry is BotProfile => entry !== undefined);
        rooms.push({ environmentId, room, members });
      }
    }

    return {
      bots,
      rooms,
      pendingPairings,
      pendingEscalations,
      workspaceProjectKeys,
      threadBadges,
      attentionCount: pendingPairings.length + pendingEscalations.length,
    };
  }).pipe(Atom.withLabel("bots:aggregated"));

  const upsertProfile = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:upsertProfile",
    tag: WS_METHODS.botsUpsertProfile,
  });
  const deleteProfile = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:deleteProfile",
    tag: WS_METHODS.botsDeleteProfile,
  });
  const upsertChannel = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:upsertChannel",
    tag: WS_METHODS.botsUpsertChannel,
  });
  const deleteChannel = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:deleteChannel",
    tag: WS_METHODS.botsDeleteChannel,
  });
  const setChannelEnabled = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:setChannelEnabled",
    tag: WS_METHODS.botsSetChannelEnabled,
  });
  const testChannel = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:testChannel",
    tag: WS_METHODS.botsTestChannel,
  });
  const resolvePairing = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:resolvePairing",
    tag: WS_METHODS.botsResolvePairing,
  });
  const resolveEscalation = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:resolveEscalation",
    tag: WS_METHODS.botsResolveEscalation,
  });
  const listDeliveries = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:listDeliveries",
    tag: WS_METHODS.botsListDeliveries,
  });
  const unbindSession = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:unbindSession",
    tag: WS_METHODS.botsUnbindSession,
  });
  const setMirroring = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:setMirroring",
    tag: WS_METHODS.botsSetMirroring,
  });
  const rotateExternalToken = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:rotateExternalToken",
    tag: WS_METHODS.botsRotateExternalToken,
  });
  const openMainThread = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:openMainThread",
    tag: WS_METHODS.botsOpenMainThread,
  });
  const upsertRoom = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:upsertRoom",
    tag: WS_METHODS.botsUpsertRoom,
  });
  const deleteRoom = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:deleteRoom",
    tag: WS_METHODS.botsDeleteRoom,
  });
  const listRoomMessages = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:listRoomMessages",
    tag: WS_METHODS.botsListRoomMessages,
  });
  const sendRoomMessage = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:sendRoomMessage",
    tag: WS_METHODS.botsSendRoomMessage,
  });

  return {
    snapshot,
    aggregated,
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
  };
}

export type { ThreadId };
