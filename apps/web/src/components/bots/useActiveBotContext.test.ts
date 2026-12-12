import { aggregateBotSnapshots } from "@t3tools/client-runtime/state/bots";
import {
  BotId,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_DISPATCH_POLICY,
  DEFAULT_BOT_QUOTA_POLICY,
  DEFAULT_BOT_SESSION_POLICY,
  DEFAULT_BOT_TOOL_BINDING,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type BotDispatchedThreadSummary,
  type BotProfile,
  type BotSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveActiveBotContext } from "./useActiveBotContext";

const nowIso = IsoDateTime.make("2026-12-10T12:00:00.000Z");

const makeProfile = (id: string, name: string, workspaceProjectId: string): BotProfile => ({
  id: BotId.make(id),
  name,
  avatar: { ...DEFAULT_BOT_AVATAR },
  workspaceProjectId: ProjectId.make(workspaceProjectId),
  allowedProjectIds: [],
  defaultModelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  },
  maxRuntimeMode: "full-access",
  systemPromptPrefix: null,
  tools: DEFAULT_BOT_TOOL_BINDING,
  dispatchPolicy: DEFAULT_BOT_DISPATCH_POLICY,
  sessionPolicy: DEFAULT_BOT_SESSION_POLICY,
  quotaPolicy: DEFAULT_BOT_QUOTA_POLICY,
  enabled: true,
  createdAt: nowIso,
  updatedAt: nowIso,
});

const emptySnapshot = (
  profiles: ReadonlyArray<BotProfile>,
  dispatchedThreads: ReadonlyArray<BotDispatchedThreadSummary>,
): BotSnapshot => ({
  profiles,
  channels: [],
  statuses: [],
  bindings: [],
  pendingPairings: [],
  pendingEscalations: [],
  dispatchedThreads,
  rooms: [],
});

describe("resolveActiveBotContext", () => {
  it("keeps the header on the current turn and reserves Done for success", () => {
    const environmentId = EnvironmentId.make("env:local");
    const bot = makeProfile("bot:local", "Local", "proj:bot-local");
    const aggregatedBots = aggregateBotSnapshots([
      { environmentId, snapshot: emptySnapshot([bot], []) },
    ]);
    const state = (status: string, pendingGuestMessageCount = 0) =>
      resolveActiveBotContext({
        aggregatedBots,
        visibleBotChildShells: [],
        activeThread: {
          id: ThreadId.make("home"),
          environmentId,
          projectId: bot.workspaceProjectId,
        },
        activeThreadShell: { latestRun: { status }, pendingGuestMessageCount },
        isServerThread: true,
        hasPendingApprovals: false,
        hasPendingUserInputs: false,
        isWorking: status === "preparing" || status === "running",
      }).activeBotSummary?.avatarState;
    expect(state("preparing")).toBe("thinking");
    expect(state("running")).toBe("working");
    expect(state("completed", 1)).toBe("notify");
    expect(state("completed")).toBe("done");
    expect(state("cancelled")).toBe("idle");
    expect(state("interrupted")).toBe("idle");
  });

  it("resolves cross-machine coding tasks, inbound bot-collab threads, and inbound avatar alerts", () => {
    const envA = EnvironmentId.make("env:studio");
    const envB = EnvironmentId.make("env:mbp");
    const botA = makeProfile("bot:commander", "Commander", "proj:bot-a");
    const botB = makeProfile("bot:dev", "Dev Bot", "proj:bot-b");
    const remoteTaskThread = ThreadId.make("th:remote-coding-c");
    const collabThread = ThreadId.make("bot-collab:cross-1");

    const aggregated = aggregateBotSnapshots([
      {
        environmentId: envA,
        snapshot: emptySnapshot(
          [botA],
          [
            {
              childThreadId: remoteTaskThread,
              botId: botA.id,
              rootThreadId: ThreadId.make("th:bot-a-home"),
              targetProjectId: ProjectId.make("proj:repo-b"),
              targetEnvironmentId: envB,
              targetEnvironmentLabel: "MacBook Pro",
              title: "Fix build on MacBook",
              worktreePath: null,
              kind: "coding",
              targetBotId: null,
              targetBotName: null,
              callerName: null,
              callerBotId: null,
              callerEnvironmentId: null,
              callerEnvironmentLabel: null,
              collaborationKind: null,
              awaitingInput: false,
              hopDepth: 0,
              status: "running",
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          ],
        ),
      },
      {
        environmentId: envB,
        snapshot: emptySnapshot(
          [botB],
          [
            {
              childThreadId: collabThread,
              botId: null,
              rootThreadId: ThreadId.make("th:bot-a-home"),
              targetProjectId: botB.workspaceProjectId,
              targetEnvironmentId: null,
              targetEnvironmentLabel: null,
              title: "Commander → Dev Bot: Review patch",
              worktreePath: null,
              kind: "bot_collaboration",
              targetBotId: botB.id,
              targetBotName: botB.name,
              callerName: "Commander",
              callerBotId: botA.id,
              callerEnvironmentId: envA,
              callerEnvironmentLabel: "M4 Mac Studio",
              collaborationKind: "handoff",
              awaitingInput: true,
              hopDepth: 1,
              status: "running",
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          ],
        ),
      },
    ]);

    // 1. Cross-machine coding task on envB still links back to Bot A on envA.
    const crossTaskCtx = resolveActiveBotContext({
      aggregatedBots: aggregated,
      visibleBotChildShells: [],
      activeThread: {
        id: remoteTaskThread,
        environmentId: envB,
        projectId: ProjectId.make("proj:repo-b"),
      },
      activeThreadShell: null,
      isServerThread: true,
      hasPendingApprovals: false,
      hasPendingUserInputs: false,
      isWorking: false,
    });
    expect(crossTaskCtx.dispatchedFromBot?.bot.profile.id).toBe(botA.id);
    expect(crossTaskCtx.dispatchedFromBot?.bot.environmentId).toBe(envA);
    expect(crossTaskCtx.activeCollaboration).toBeNull();

    // 2. Opening bot-collab:* on envB resolves activeCollaboration and matchedBotEntry (Dev Bot) with alert state.
    const collabCtx = resolveActiveBotContext({
      aggregatedBots: aggregated,
      visibleBotChildShells: [],
      activeThread: {
        id: collabThread,
        environmentId: envB,
        projectId: botB.workspaceProjectId,
      },
      activeThreadShell: null,
      isServerThread: true,
      hasPendingApprovals: false,
      hasPendingUserInputs: false,
      isWorking: false,
    });
    expect(collabCtx.activeCollaboration?.childThreadId).toBe(collabThread);
    expect(collabCtx.activeCollaboration?.callerName).toBe("Commander");
    expect(collabCtx.activeCollaboration?.callerEnvironmentId).toBe(envA);
    expect(collabCtx.matchedBotEntry?.profile.id).toBe(botB.id);
    expect(collabCtx.activeBotSummary?.avatarState).toBe("alert");

    // 3. Bot A with an active dispatched coding task (and no awaiting-input collaboration) resolves "working".
    const workingAggregated = aggregateBotSnapshots([
      {
        environmentId: envA,
        snapshot: emptySnapshot(
          [botA],
          [
            {
              childThreadId: remoteTaskThread,
              botId: botA.id,
              rootThreadId: ThreadId.make("th:bot-a-home"),
              targetProjectId: ProjectId.make("proj:repo-b"),
              targetEnvironmentId: envB,
              targetEnvironmentLabel: "MacBook Pro",
              title: "Fix build on MacBook",
              worktreePath: null,
              kind: "coding",
              targetBotId: null,
              targetBotName: null,
              callerName: null,
              callerBotId: null,
              callerEnvironmentId: null,
              callerEnvironmentLabel: null,
              collaborationKind: null,
              awaitingInput: false,
              hopDepth: 0,
              status: "running",
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          ],
        ),
      },
    ]);
    const workingCtx = resolveActiveBotContext({
      aggregatedBots: workingAggregated,
      visibleBotChildShells: [],
      activeThread: {
        id: ThreadId.make("th:bot-a-home"),
        environmentId: envA,
        projectId: botA.workspaceProjectId,
      },
      activeThreadShell: null,
      isServerThread: true,
      hasPendingApprovals: false,
      hasPendingUserInputs: false,
      isWorking: false,
    });
    expect(workingCtx.activeBotSummary?.avatarState).toBe("working");

    // 4. Disabled bot resolves "sleep", and failed latestRun resolves "error".
    const pausedBot: BotProfile = { ...botA, enabled: false };
    const pausedAggregated = aggregateBotSnapshots([
      { environmentId: envA, snapshot: emptySnapshot([pausedBot], []) },
    ]);
    const sleepCtx = resolveActiveBotContext({
      aggregatedBots: pausedAggregated,
      visibleBotChildShells: [],
      activeThread: {
        id: ThreadId.make("th:bot-a-home"),
        environmentId: envA,
        projectId: botA.workspaceProjectId,
      },
      activeThreadShell: null,
      isServerThread: true,
      hasPendingApprovals: false,
      hasPendingUserInputs: false,
      isWorking: false,
    });
    expect(sleepCtx.activeBotSummary?.avatarState).toBe("sleep");

    const errorAggregated = aggregateBotSnapshots([
      { environmentId: envA, snapshot: emptySnapshot([botA], []) },
    ]);
    const errorCtx = resolveActiveBotContext({
      aggregatedBots: errorAggregated,
      visibleBotChildShells: [],
      activeThread: {
        id: ThreadId.make("th:bot-a-home"),
        environmentId: envA,
        projectId: botA.workspaceProjectId,
      },
      activeThreadShell: { latestRun: { status: "failed" } },
      isServerThread: true,
      hasPendingApprovals: false,
      hasPendingUserInputs: false,
      isWorking: false,
    });
    expect(errorCtx.activeBotSummary?.avatarState).toBe("error");
  });
});
