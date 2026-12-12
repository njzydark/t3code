import {
  AuthOrchestrationReadScope,
  type BotAvatar,
  type BotChannel,
  type BotChannelId,
  type BotChannelStatus,
  type BotCollaborationKind,
  type BotDispatchedThreadSummary,
  type BotEscalationRequest,
  type BotId,
  type BotPairingRequest,
  type BotProfile,
  type BotRoom,
  type BotSessionBinding,
  type BotSnapshot,
  type BotWorkspaceFile,
  type BotWorkspaceFileKind,
  type EnvironmentId,
  type IsoDateTime,
  type ProjectId,
  type ThreadId,
  WS_METHODS,
  sessionGrantsScope,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";

import type { BotAvatarVisualState } from "../botAvatar.ts";
import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { hasUnseenCompletion, resolveThreadListStatus } from "./threadStatus.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export interface ScopedBotCollaboration {
  readonly direction: "outbound" | "inbound";
  readonly targetEnvironmentId: EnvironmentId;
  readonly targetEnvironmentLabel: string | null;
  readonly childThreadId: ThreadId;
  readonly targetProjectId: ProjectId;
  readonly targetBotId: BotId | null;
  readonly targetBotName: string | null;
  readonly targetBotAvatar: BotAvatar | null;
  readonly callerEnvironmentId: EnvironmentId | null;
  readonly callerEnvironmentLabel: string | null;
  readonly callerThreadId: ThreadId;
  readonly callerBotId: BotId | null;
  readonly callerName: string | null;
  readonly callerBotAvatar: BotAvatar | null;
  readonly collaborationKind: BotCollaborationKind | null;
  readonly title: string | null;
  readonly hopDepth: number;
  readonly status: BotDispatchedThreadSummary["status"];
  readonly awaitingInput: boolean;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly raw: BotDispatchedThreadSummary;
}

export interface ScopedBotProfile {
  readonly environmentId: EnvironmentId;
  readonly profile: BotSnapshot["profiles"][number];
  readonly channels: ReadonlyArray<{
    readonly channel: BotChannel;
    readonly status: BotChannelStatus | null;
  }>;
  readonly bindings: ReadonlyArray<BotSessionBinding>;
  /** Pure cross-project dispatched coding tasks (excludes workspace-internal subagents and bot collaborations). */
  readonly codingTasks: ReadonlyArray<BotDispatchedThreadSummary>;
  /** Deduplicated bidirectional bot collaborations (outbound + inbound, merged across connected environments). */
  readonly collaborations: ReadonlyArray<ScopedBotCollaboration>;
  /** Compatibility list combining coding tasks and bidirectional collaborations. */
  readonly dispatchedThreads: ReadonlyArray<BotDispatchedThreadSummary>;
  readonly pendingPairings: ReadonlyArray<BotPairingRequest>;
  readonly pendingEscalations: ReadonlyArray<BotEscalationRequest>;
}

export const BOT_RESULT_LABELS = {
  completed: msg("Completed · Unread"),
  failed: msg("Failed"),
  cancelled: msg("Cancelled"),
  interrupted: msg("Interrupted"),
};

function botThreadStatus(shell: EnvironmentThreadShell) {
  const status = resolveThreadListStatus(shell);
  if (status === "approval" || status === "input" || status === "request") return status;
  if (status === "failed" || status === "limited") return "failed";
  if (status !== "ready") return "running";
  const run = shell.latestRun?.status;
  if (run === "queued" || run === "preparing" || run === "starting" || run === "waiting")
    return "running";
  return run;
}

// Older servers can return a group or a different user's DM from openMainThread.
// A partial shell, on the other hand, can legitimately omit a settled home.
export function canOpenBotMainThread(
  bot: ScopedBotProfile,
  threadId: ThreadId,
  shell: EnvironmentThreadShell | null,
) {
  if (threadId.startsWith("bot-room:") || threadId.startsWith("bot-collab:")) return false;
  if (
    shell &&
    (shell.environmentId !== bot.environmentId ||
      shell.id !== threadId ||
      shell.projectId !== bot.profile.workspaceProjectId ||
      shell.deletedAt !== null ||
      shell.archivedAt !== null ||
      shell.lineage.parentThreadId !== null ||
      shell.delegatedFrom !== null)
  )
    return false;
  if (
    bot.dispatchedThreads.some(
      (task) =>
        task.childThreadId === threadId &&
        (task.targetEnvironmentId ?? bot.environmentId) === bot.environmentId,
    )
  )
    return false;
  return bot.bindings.every((binding) => {
    if (binding.threadId !== threadId) return true;
    const channel = bot.channels.find(({ channel }) => channel.id === binding.channelId)?.channel;
    return (
      binding.chatKind === "direct" &&
      (binding.overrideProjectId === null ||
        binding.overrideProjectId === bot.profile.workspaceProjectId) &&
      binding.overrideEnvironmentId === null &&
      channel &&
      channel.config.kind !== "external_api" &&
      channel.config.allowedUserIds.length > 0 &&
      binding.conversationKey === `${channel.kind}:dm:${channel.config.allowedUserIds[0]}`
    );
  });
}

export function getBotConversations(
  bot: ScopedBotProfile,
  shells: readonly EnvironmentThreadShell[],
  currentThreadId?: ThreadId,
) {
  const bound = new Set(bot.bindings.map((binding) => binding.threadId));
  const children = new Set<ThreadId>();
  const pending = new Set<ThreadId>();
  for (const task of bot.dispatchedThreads) {
    if ((task.targetEnvironmentId ?? bot.environmentId) === bot.environmentId)
      children.add(task.childThreadId);
    if (
      task.status === "running" &&
      (task.callerEnvironmentId ?? bot.environmentId) === bot.environmentId
    )
      pending.add(task.rootThreadId);
  }
  return shells
    .filter(
      (shell) =>
        shell.environmentId === bot.environmentId &&
        (shell.projectId === bot.profile.workspaceProjectId || bound.has(shell.id)) &&
        shell.deletedAt === null &&
        shell.archivedAt === null &&
        shell.lineage.parentThreadId === null &&
        shell.delegatedFrom === null &&
        !shell.id.startsWith("bot-room:") &&
        !shell.id.startsWith("bot-collab:") &&
        !children.has(shell.id) &&
        (shell.latestRun !== null || shell.id === currentThreadId || bound.has(shell.id)),
    )
    .map((shell) => {
      const run = botThreadStatus(shell);
      // The dispatching turn can finish while the bot still owes a summary.
      const status = run === "completed" && pending.has(shell.id) ? "running" : run;
      const completedAt = shell.latestRun?.completedAt;
      const result =
        (status === "completed" ||
          status === "failed" ||
          status === "interrupted" ||
          status === "cancelled") &&
        shell.id !== currentThreadId &&
        !!completedAt &&
        !!shell.lastVisitedAt &&
        Number.isFinite(Date.parse(shell.lastVisitedAt)) &&
        (status === "completed"
          ? hasUnseenCompletion(shell)
          : Date.parse(completedAt) > Date.parse(shell.lastVisitedAt))
          ? { threadId: shell.id, status, completedAt }
          : null;
      return { shell, status, result };
    });
}

export function resolveBotAvatarState(
  profile: BotProfile,
  activity: {
    readonly alert: boolean;
    readonly notify: boolean;
    readonly working: boolean;
    readonly thinking: boolean;
    readonly status: string | undefined;
  },
): BotAvatarVisualState {
  if (!profile.enabled) return "sleep";
  if (activity.alert) return "alert";
  if (activity.notify) return "notify";
  if (activity.working || activity.status === "running") return "working";
  if (
    activity.thinking ||
    activity.status === "preparing" ||
    activity.status === "queued" ||
    activity.status === "starting" ||
    activity.status === "waiting"
  )
    return "thinking";
  if (activity.status === "failed") return "error";
  if (
    activity.status === "completed" &&
    (profile.avatar.kind === "living" || profile.avatar.kind === "bloub")
  )
    return "done";
  return "idle";
}

export function botListActivity(
  bot: ScopedBotProfile,
  shells: readonly EnvironmentThreadShell[],
  shellByKey: ReadonlyMap<string, EnvironmentThreadShell>,
) {
  let approvals = bot.pendingPairings.length + bot.pendingEscalations.length;
  let inputs = 0;
  let working = false;
  let executing = false;
  let requests = 0;
  let runningTasks = 0;
  const conversations = getBotConversations(bot, shells);
  const result = conversations.reduce<(typeof conversations)[number]["result"]>(
    (latest, { result }) =>
      result && (!latest || Date.parse(result.completedAt) > Date.parse(latest.completedAt))
        ? result
        : latest,
    null,
  );

  for (const task of bot.dispatchedThreads) {
    const target = task.targetEnvironmentId ?? bot.environmentId;
    const child = shellByKey.get(`${target}:${task.childThreadId}`);
    const status = child && botThreadStatus(child);
    if (status === "approval") approvals++;
    else if (status === "input" || status === "request" || task.awaitingInput) inputs++;
    // The child run can finish before its own delegates settle and the caller is woken.
    if (task.status === "running" || status === "running") runningTasks++;
  }

  for (const { shell, status } of conversations) {
    if (status === "approval") approvals++;
    else if (status === "input") inputs++;
    else if (status === "request") requests++;
    else if (status === "running") {
      working = true;
      executing ||=
        shell.latestRun?.status === "running" ||
        shell.runtime?.status === "running" ||
        shell.remoteWorking === true;
    }
  }
  const alertCount = approvals + inputs + requests;
  const avatarState = resolveBotAvatarState(bot.profile, {
    alert: approvals + inputs > 0,
    notify: requests > 0,
    working: executing || runningTasks > 0,
    thinking: working,
    status: result?.status,
  });
  return {
    avatarState,
    approvals,
    alertCount,
    working,
    runningTasks,
    result: bot.profile.enabled && !alertCount && !working && !runningTasks ? result : null,
  };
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
  /** Keyed by `botScopedKey(targetEnvironmentId, childThreadId)` for O(1) collaboration context lookup. */
  readonly collaborationsByThreadKey: ReadonlyMap<string, ScopedBotCollaboration>;
  readonly attentionCount: number;
}

export const BOT_WORKSPACE_CORE_FILES = [
  "SOUL.md",
  "IDENTITY.md",
  "MEMORY.md",
  "PREFERENCES.md",
] as const;

export const BOT_WORKSPACE_FILE_PATH_PATTERN =
  /^(?:SOUL\.md|IDENTITY\.md|MEMORY\.md|PREFERENCES\.md|topics\/[a-z0-9][a-z0-9-_]{0,63}\.md)$/;

const botWorkspaceTextEncoder = new TextEncoder();

export function isPermittedBotWorkspaceFilePath(relativePath: string): boolean {
  return BOT_WORKSPACE_FILE_PATH_PATTERN.test(relativePath.trim());
}

export interface BotWorkspaceFileListEntry {
  readonly relativePath: string;
  readonly kind: BotWorkspaceFileKind;
  readonly exists: boolean;
  readonly updatedAt: IsoDateTime | null;
  readonly sha256: BotWorkspaceFile["sha256"] | null;
  readonly byteLength: number;
}

const BOT_WORKSPACE_CORE_FILE_KIND: Record<
  (typeof BOT_WORKSPACE_CORE_FILES)[number],
  Exclude<BotWorkspaceFileKind, "topic">
> = {
  "SOUL.md": "soul",
  "IDENTITY.md": "identity",
  "MEMORY.md": "memory",
  "PREFERENCES.md": "preferences",
};

export function mergeBotWorkspaceFileList(
  files: ReadonlyArray<BotWorkspaceFile>,
): ReadonlyArray<BotWorkspaceFileListEntry> {
  const byPath = new Map<string, BotWorkspaceFile>();
  for (const file of files) {
    byPath.set(file.relativePath, file);
  }

  const coreEntries: Array<BotWorkspaceFileListEntry> = BOT_WORKSPACE_CORE_FILES.map(
    (relativePath) => {
      const existing = byPath.get(relativePath);
      return {
        relativePath,
        kind: existing?.kind ?? BOT_WORKSPACE_CORE_FILE_KIND[relativePath],
        exists: existing !== undefined,
        updatedAt: existing?.updatedAt ?? null,
        sha256: existing?.sha256 ?? null,
        byteLength: existing ? botWorkspaceTextEncoder.encode(existing.content).length : 0,
      };
    },
  );

  const topicEntries: Array<BotWorkspaceFileListEntry> = files
    .filter((file) => file.kind === "topic")
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
    .map((file) => ({
      relativePath: file.relativePath,
      kind: "topic",
      exists: true,
      updatedAt: file.updatedAt,
      sha256: file.sha256,
      byteLength: botWorkspaceTextEncoder.encode(file.content).length,
    }));

  return [...coreEntries, ...topicEntries];
}

export function isBotWorkspaceConflictError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== null && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const record = current as {
      readonly _tag?: unknown;
      readonly code?: unknown;
      readonly cause?: unknown;
      readonly error?: unknown;
    };
    if (
      (record._tag === "BotError" || record._tag === "BotWorkspaceError") &&
      record.code === "conflict"
    ) {
      return true;
    }
    current = record.cause ?? record.error ?? null;
  }
  return false;
}

export function formatBotWorkspaceBytes(content: string): string {
  const bytes = botWorkspaceTextEncoder.encode(content).length;
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function botScopedKey(environmentId: EnvironmentId, id: string): string {
  return `${environmentId}::${id}`;
}

interface MutableMergedCollaboration {
  targetEnvironmentId: EnvironmentId;
  targetEnvironmentLabel: string | null;
  childThreadId: ThreadId;
  targetProjectId: ProjectId;
  targetBotId: BotId | null;
  targetBotName: string | null;
  callerEnvironmentId: EnvironmentId | null;
  callerEnvironmentLabel: string | null;
  callerThreadId: ThreadId;
  callerBotId: BotId | null;
  callerName: string | null;
  collaborationKind: BotCollaborationKind | null;
  title: string | null;
  hopDepth: number;
  status: BotDispatchedThreadSummary["status"];
  awaitingInput: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  hasAuthoritativeTarget: boolean;
  raw: BotDispatchedThreadSummary;
}

export function aggregateBotSnapshots(
  snapshots: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel?: string | null;
    readonly snapshot: BotSnapshot;
  }>,
): AggregatedBotState {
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

  const envLabelById = new Map<EnvironmentId, string>();
  const profileByEnvBotKey = new Map<string, BotProfile>();
  const mergedCollaborations = new Map<string, MutableMergedCollaboration>();

  // Pass 1: index environments, profiles, badges, governance items, and rooms;
  // merge bidirectional collaboration records across connected environments by (targetEnvId, childThreadId).
  for (const { environmentId, environmentLabel, snapshot: data } of snapshots) {
    if (environmentLabel) {
      envLabelById.set(environmentId, environmentLabel);
    }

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
      profileByEnvBotKey.set(botScopedKey(environmentId, profile.id), profile);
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

    for (const room of data.rooms) {
      const members = room.memberBotIds
        .map((id) => profileById.get(id))
        .filter((entry): entry is BotProfile => entry !== undefined);
      rooms.push({ environmentId, room, members });
    }

    for (const d of data.dispatchedThreads) {
      if (d.kind !== "bot_collaboration") continue;
      const targetEnvId = d.targetEnvironmentId ?? environmentId;
      const key = botScopedKey(targetEnvId, d.childThreadId);
      const isAuthoritativeTarget = targetEnvId === environmentId;
      const inferredCallerEnvId =
        d.callerEnvironmentId ??
        (d.targetEnvironmentId !== null && d.targetEnvironmentId !== environmentId
          ? environmentId
          : d.botId !== null
            ? environmentId
            : null);
      const inferredCallerBotId = d.callerBotId ?? d.botId;
      const inferredTargetLabel =
        d.targetEnvironmentLabel ??
        (isAuthoritativeTarget ? (environmentLabel ?? null) : null) ??
        envLabelById.get(targetEnvId) ??
        null;
      const inferredCallerLabel =
        d.callerEnvironmentLabel ??
        (inferredCallerEnvId !== null ? (envLabelById.get(inferredCallerEnvId) ?? null) : null);

      const existing = mergedCollaborations.get(key);
      if (!existing) {
        mergedCollaborations.set(key, {
          targetEnvironmentId: targetEnvId,
          targetEnvironmentLabel: inferredTargetLabel,
          childThreadId: d.childThreadId,
          targetProjectId: d.targetProjectId,
          targetBotId: d.targetBotId,
          targetBotName: d.targetBotName ?? null,
          callerEnvironmentId: inferredCallerEnvId,
          callerEnvironmentLabel: inferredCallerLabel,
          callerThreadId: d.rootThreadId,
          callerBotId: inferredCallerBotId,
          callerName: d.callerName ?? null,
          collaborationKind: d.collaborationKind ?? null,
          title: d.title,
          hopDepth: d.hopDepth,
          status: d.status,
          awaitingInput: d.awaitingInput === true,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          hasAuthoritativeTarget: isAuthoritativeTarget,
          raw: d,
        });
      } else {
        existing.targetEnvironmentLabel = existing.targetEnvironmentLabel ?? inferredTargetLabel;
        existing.targetBotId = existing.targetBotId ?? d.targetBotId;
        existing.targetBotName = existing.targetBotName ?? d.targetBotName ?? null;
        existing.callerEnvironmentId = existing.callerEnvironmentId ?? inferredCallerEnvId;
        existing.callerEnvironmentLabel = existing.callerEnvironmentLabel ?? inferredCallerLabel;
        existing.callerBotId = existing.callerBotId ?? inferredCallerBotId;
        existing.callerName = existing.callerName ?? d.callerName ?? null;
        existing.collaborationKind = existing.collaborationKind ?? d.collaborationKind ?? null;
        existing.title = existing.title ?? d.title;
        existing.hopDepth = Math.max(existing.hopDepth, d.hopDepth);
        if (d.createdAt < existing.createdAt) {
          existing.createdAt = d.createdAt;
        }
        if (d.updatedAt > existing.updatedAt) {
          existing.updatedAt = d.updatedAt;
        }
        // Prefer the target machine's status & approval state when connected because the
        // `bot-collab:*` thread executes there; otherwise take the fresher timestamp.
        if (isAuthoritativeTarget && !existing.hasAuthoritativeTarget) {
          existing.hasAuthoritativeTarget = true;
          existing.targetProjectId = d.targetProjectId;
          existing.status = d.status;
          existing.awaitingInput = d.awaitingInput === true;
          existing.raw = d;
        } else if (
          isAuthoritativeTarget === existing.hasAuthoritativeTarget &&
          d.updatedAt >= existing.updatedAt
        ) {
          existing.status = d.status;
          existing.awaitingInput = d.awaitingInput === true || existing.awaitingInput;
          existing.raw = d;
        }
      }
    }
  }

  // Finalize canonical collaborations map with resolved bot names, avatars, and environment labels.
  const collaborationsByThreadKey = new Map<string, ScopedBotCollaboration>();
  for (const [key, item] of mergedCollaborations) {
    const targetProfile =
      item.targetBotId !== null
        ? profileByEnvBotKey.get(botScopedKey(item.targetEnvironmentId, item.targetBotId))
        : undefined;
    const callerProfile =
      item.callerBotId !== null && item.callerEnvironmentId !== null
        ? profileByEnvBotKey.get(botScopedKey(item.callerEnvironmentId, item.callerBotId))
        : undefined;
    const resolvedTargetEnvLabel =
      item.targetEnvironmentLabel ?? envLabelById.get(item.targetEnvironmentId) ?? null;
    const resolvedCallerEnvLabel =
      item.callerEnvironmentLabel ??
      (item.callerEnvironmentId !== null
        ? (envLabelById.get(item.callerEnvironmentId) ?? null)
        : null);

    collaborationsByThreadKey.set(key, {
      direction: "inbound",
      targetEnvironmentId: item.targetEnvironmentId,
      targetEnvironmentLabel: resolvedTargetEnvLabel,
      childThreadId: item.childThreadId,
      targetProjectId: item.targetProjectId,
      targetBotId: item.targetBotId,
      targetBotName: targetProfile?.name ?? item.targetBotName ?? null,
      targetBotAvatar: targetProfile?.avatar ?? null,
      callerEnvironmentId: item.callerEnvironmentId,
      callerEnvironmentLabel: resolvedCallerEnvLabel,
      callerThreadId: item.callerThreadId,
      callerBotId: item.callerBotId,
      callerName: callerProfile?.name ?? item.callerName,
      callerBotAvatar: callerProfile?.avatar ?? null,
      collaborationKind: item.collaborationKind,
      title: item.title,
      hopDepth: item.hopDepth,
      status: item.status,
      awaitingInput: item.awaitingInput,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      raw: {
        ...item.raw,
        targetEnvironmentId: item.targetEnvironmentId,
        targetEnvironmentLabel: resolvedTargetEnvLabel,
        targetBotId: item.targetBotId,
        targetBotName: targetProfile?.name ?? item.targetBotName ?? null,
        callerName: callerProfile?.name ?? item.callerName,
        callerBotId: item.callerBotId,
        callerEnvironmentId: item.callerEnvironmentId,
        callerEnvironmentLabel: resolvedCallerEnvLabel,
        collaborationKind: item.collaborationKind,
        awaitingInput: item.awaitingInput,
        status: item.status,
        updatedAt: item.updatedAt,
      },
    });
  }

  // Pass 2: assemble per-bot profiles with pure coding tasks + bidirectional collaborations.
  for (const { environmentId, snapshot: data } of snapshots) {
    const statusByChannel = new Map<BotChannelId, BotChannelStatus>();
    for (const s of data.statuses) {
      statusByChannel.set(s.channelId, s);
    }

    for (const profile of data.profiles) {
      const ownChannels = data.channels
        .filter((ch) => ch.botId === profile.id)
        .map((channel) => ({ channel, status: statusByChannel.get(channel.id) ?? null }));
      const ownChannelIds = new Set(ownChannels.map((item) => item.channel.id));

      // Pure cross-project coding tasks: exclude bot collaborations and workspace-internal subagents.
      const codingTasks = data.dispatchedThreads.filter((d) => {
        if (d.botId !== profile.id || d.kind === "bot_collaboration") return false;
        const targetEnv = d.targetEnvironmentId ?? environmentId;
        const isWorkspaceInternalSubagent =
          targetEnv === environmentId && d.targetProjectId === profile.workspaceProjectId;
        return !isWorkspaceInternalSubagent;
      });

      const botCollaborations: Array<ScopedBotCollaboration> = [];
      for (const collab of collaborationsByThreadKey.values()) {
        const isOutbound =
          collab.callerBotId === profile.id && collab.callerEnvironmentId === environmentId;
        const isInbound =
          collab.targetBotId === profile.id && collab.targetEnvironmentId === environmentId;
        if (isOutbound) {
          botCollaborations.push({ ...collab, direction: "outbound" });
        } else if (isInbound) {
          botCollaborations.push({ ...collab, direction: "inbound" });
        }
      }
      botCollaborations.sort((a, b) => {
        const aActive = a.status === "running" || a.awaitingInput ? 1 : 0;
        const bActive = b.status === "running" || b.awaitingInput ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        return b.updatedAt.localeCompare(a.updatedAt);
      });

      // Compatibility list: coding tasks + deduplicated collaborations.
      const compatById = new Map<string, BotDispatchedThreadSummary>();
      for (const task of codingTasks) {
        compatById.set(
          botScopedKey(task.targetEnvironmentId ?? environmentId, task.childThreadId),
          task,
        );
      }
      for (const collab of botCollaborations) {
        compatById.set(botScopedKey(collab.targetEnvironmentId, collab.childThreadId), collab.raw);
      }
      const dispatchedThreads = [...compatById.values()].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );

      bots.push({
        environmentId,
        profile,
        channels: ownChannels,
        bindings: data.bindings.filter((b) => b.botId === profile.id),
        codingTasks,
        collaborations: botCollaborations,
        dispatchedThreads,
        pendingPairings: data.pendingPairings.filter((p) => ownChannelIds.has(p.channelId)),
        pendingEscalations: data.pendingEscalations.filter((e) => e.botId === profile.id),
      });
    }
  }

  return {
    bots,
    rooms,
    pendingPairings,
    pendingEscalations,
    workspaceProjectKeys,
    threadBadges,
    collaborationsByThreadKey,
    attentionCount: pendingPairings.length + pendingEscalations.length,
  };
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
    const connectedSnapshots: Array<{
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string | null;
      readonly snapshot: BotSnapshot;
    }> = [];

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
      connectedSnapshots.push({
        environmentId,
        environmentLabel: Option.isSome(entry.profile) ? entry.profile.value.label : null,
        snapshot: result.value,
      });
    }

    return aggregateBotSnapshots(connectedSnapshots);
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
  const listWorkspaceFiles = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:listWorkspaceFiles",
    tag: WS_METHODS.botsListWorkspaceFiles,
  });
  const readWorkspaceFile = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:readWorkspaceFile",
    tag: WS_METHODS.botsReadWorkspaceFile,
  });
  const writeWorkspaceFile = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:writeWorkspaceFile",
    tag: WS_METHODS.botsWriteWorkspaceFile,
  });
  const deleteWorkspaceFile = createEnvironmentRpcCommand(input.runtime, {
    label: "bots:deleteWorkspaceFile",
    tag: WS_METHODS.botsDeleteWorkspaceFile,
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
    listWorkspaceFiles,
    readWorkspaceFile,
    writeWorkspaceFile,
    deleteWorkspaceFile,
  };
}

export type { ThreadId };
