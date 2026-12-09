import { useAtomValue } from "@effect/atom-react";
import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import type { ScopedBotProfile } from "@t3tools/client-runtime/state/bots";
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

export function useActiveBotContext({
  activeThread,
  activeThreadShell,
  isServerThread,
  hasPendingApprovals,
  hasPendingUserInputs,
  isWorking,
}: {
  activeThread: {
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  } | null;
  activeThreadShell: {
    readonly hasPendingApprovals?: boolean | undefined;
    readonly hasPendingUserInput?: boolean | undefined;
  } | null;
  isServerThread: boolean;
  hasPendingApprovals: boolean;
  hasPendingUserInputs: boolean;
  isWorking: boolean;
}): {
  readonly dispatchedFromBot: {
    readonly bot: ScopedBotProfile;
    readonly task: BotDispatchedThreadSummary;
  } | null;
  readonly matchedBotEntry: ScopedBotProfile | null;
  readonly activeBotSummary: {
    readonly profile: BotProfile;
    readonly avatarState: BotAvatarVisualState;
  } | null;
} {
  const aggregatedBots = useAtomValue(botClients.aggregated);

  const dispatchedFromBot =
    activeThread && isServerThread
      ? (() => {
          for (const bot of aggregatedBots.bots) {
            const task = bot.dispatchedThreads.find(
              (entry) =>
                entry.childThreadId === activeThread.id &&
                (entry.targetEnvironmentId ?? bot.environmentId) === activeThread.environmentId &&
                bot.environmentId === activeThread.environmentId,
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

  const visibleBotChildShells = useVisibleThreadShells(matchedBotEntry !== null);

  const activeBotAvatarState: BotAvatarVisualState = matchedBotEntry
    ? (() => {
        const hasAlert =
          hasPendingApprovals ||
          hasPendingUserInputs ||
          activeThreadShell?.hasPendingApprovals === true ||
          activeThreadShell?.hasPendingUserInput === true ||
          matchedBotEntry.pendingPairings.length > 0 ||
          matchedBotEntry.pendingEscalations.length > 0 ||
          matchedBotEntry.dispatchedThreads.some((task) => {
            const targetEnv = task.targetEnvironmentId ?? matchedBotEntry.environmentId;
            const child = visibleBotChildShells.find(
              (shell) => shell.environmentId === targetEnv && shell.id === task.childThreadId,
            );
            return child?.hasPendingApprovals === true || child?.hasPendingUserInput === true;
          });
        if (hasAlert) return "alert";

        const hasRunningTask = matchedBotEntry.dispatchedThreads.some((task) => {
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
        });
        return isWorking || hasRunningTask ? "thinking" : "idle";
      })()
    : "idle";

  const activeBotSummary = matchedBotEntry
    ? {
        profile: matchedBotEntry.profile,
        avatarState: activeBotAvatarState,
      }
    : null;

  return {
    dispatchedFromBot,
    matchedBotEntry,
    activeBotSummary,
  };
}
