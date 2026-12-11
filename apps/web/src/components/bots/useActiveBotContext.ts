import { useAtomValue } from "@effect/atom-react";
import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import {
  botScopedKey,
  type AggregatedBotState,
  type ScopedBotCollaboration,
  type ScopedBotProfile,
} from "@t3tools/client-runtime/state/bots";
import type {
  BotDispatchedThreadSummary,
  BotProfile,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";

import { botClients } from "../../state/bots";
import { useVisibleThreadShells } from "../../state/entities";

const SETTLED_RUN_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);

export interface ActiveBotContextInput {
  readonly activeThread: {
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  } | null;
  readonly activeThreadShell: {
    readonly hasPendingApprovals?: boolean | undefined;
    readonly hasPendingUserInput?: boolean | undefined;
    readonly latestRun?: { readonly status?: string | undefined } | null | undefined;
  } | null;
  readonly isServerThread: boolean;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInputs: boolean;
  readonly isWorking: boolean;
}

export interface ActiveBotContextResult {
  readonly activeCollaboration: ScopedBotCollaboration | null;
  readonly dispatchedFromBot: {
    readonly bot: ScopedBotProfile;
    readonly task: BotDispatchedThreadSummary;
  } | null;
  readonly matchedBotEntry: ScopedBotProfile | null;
  readonly activeBotSummary: {
    readonly profile: BotProfile;
    readonly avatarState: BotAvatarVisualState;
  } | null;
}

export function resolveActiveBotContext({
  aggregatedBots,
  visibleBotChildShells,
  activeThread,
  activeThreadShell,
  isServerThread,
  hasPendingApprovals,
  hasPendingUserInputs,
  isWorking,
}: ActiveBotContextInput & {
  readonly aggregatedBots: AggregatedBotState;
  readonly visibleBotChildShells: ReadonlyArray<{
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly hasPendingApprovals?: boolean | undefined;
    readonly hasPendingUserInput?: boolean | undefined;
    readonly latestRun?: { readonly status?: string | undefined } | null | undefined;
  }>;
}): ActiveBotContextResult {
  const activeCollaboration =
    activeThread && isServerThread
      ? (aggregatedBots.collaborationsByThreadKey.get(
          botScopedKey(activeThread.environmentId, activeThread.id),
        ) ?? null)
      : null;

  const dispatchedFromBot =
    activeThread && isServerThread
      ? (() => {
          for (const bot of aggregatedBots.bots) {
            const task = bot.codingTasks.find(
              (entry) =>
                entry.childThreadId === activeThread.id &&
                (entry.targetEnvironmentId ?? bot.environmentId) === activeThread.environmentId,
            );
            if (task) return { bot, task };
          }
          return null;
        })()
      : null;

  const matchedBotEntry =
    activeThread && isServerThread
      ? (aggregatedBots.bots.find(
          (entry) =>
            entry.environmentId === activeThread.environmentId &&
            (entry.profile.workspaceProjectId === activeThread.projectId ||
              entry.bindings.some((binding) => binding.threadId === activeThread.id)),
        ) ?? null)
      : null;

  const activeBotAvatarState: BotAvatarVisualState = matchedBotEntry
    ? (() => {
        if (!matchedBotEntry.profile.enabled) return "sleep";

        const hasAlert =
          hasPendingApprovals ||
          hasPendingUserInputs ||
          activeThreadShell?.hasPendingApprovals === true ||
          activeThreadShell?.hasPendingUserInput === true ||
          matchedBotEntry.pendingPairings.length > 0 ||
          matchedBotEntry.pendingEscalations.length > 0 ||
          matchedBotEntry.codingTasks.some((task) => {
            const targetEnv = task.targetEnvironmentId ?? matchedBotEntry.environmentId;
            const child = visibleBotChildShells.find(
              (shell) => shell.environmentId === targetEnv && shell.id === task.childThreadId,
            );
            return child?.hasPendingApprovals === true || child?.hasPendingUserInput === true;
          }) ||
          matchedBotEntry.collaborations.some((collab) => {
            if (collab.awaitingInput) return true;
            const child = visibleBotChildShells.find(
              (shell) =>
                shell.environmentId === collab.targetEnvironmentId &&
                shell.id === collab.childThreadId,
            );
            return child?.hasPendingApprovals === true || child?.hasPendingUserInput === true;
          });
        if (hasAlert) return "alert";

        if (isWorking) return "thinking";

        const hasRunningTask =
          matchedBotEntry.codingTasks.some((task) => {
            if (task.status !== "running") return false;
            const targetEnv = task.targetEnvironmentId ?? matchedBotEntry.environmentId;
            const child = visibleBotChildShells.find(
              (shell) => shell.environmentId === targetEnv && shell.id === task.childThreadId,
            );
            const latestStatus = child?.latestRun?.status;
            if (latestStatus && SETTLED_RUN_STATUSES.has(latestStatus)) {
              return false;
            }
            return true;
          }) || matchedBotEntry.collaborations.some((collab) => collab.status === "running");
        if (hasRunningTask) return "working";

        if (activeThreadShell?.latestRun?.status === "failed") return "error";

        return "idle";
      })()
    : "idle";

  const activeBotSummary = matchedBotEntry
    ? {
        profile: matchedBotEntry.profile,
        avatarState: activeBotAvatarState,
      }
    : null;

  return {
    activeCollaboration,
    dispatchedFromBot,
    matchedBotEntry,
    activeBotSummary,
  };
}

export function useActiveBotContext(input: ActiveBotContextInput): ActiveBotContextResult {
  const aggregatedBots = useAtomValue(botClients.aggregated);

  const hasMatchedBot =
    input.activeThread !== null &&
    input.isServerThread &&
    aggregatedBots.bots.some(
      (entry) =>
        entry.environmentId === input.activeThread?.environmentId &&
        (entry.profile.workspaceProjectId === input.activeThread.projectId ||
          entry.bindings.some((binding) => binding.threadId === input.activeThread?.id)),
    );

  const visibleBotChildShells = useVisibleThreadShells(hasMatchedBot);

  return resolveActiveBotContext({
    ...input,
    aggregatedBots,
    visibleBotChildShells,
  });
}
