import { createListedThreadGroupsCache, threadGroupEditTargets } from "./threadGroups.ts";
import { filterVisibleThreadListThreads } from "./threadList.ts";
import {
  BotError,
  BotId,
  BotSha256Hex,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_DISPATCH_POLICY,
  DEFAULT_BOT_QUOTA_POLICY,
  DEFAULT_BOT_SESSION_POLICY,
  DEFAULT_BOT_TOOL_BINDING,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type BotDispatchedThreadSummary,
  type BotProfile,
  type BotSnapshot,
  type BotWorkspaceFile,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  aggregateBotSnapshots,
  botListActivity,
  canOpenBotMainThread,
  getBotConversations,
  BOT_WORKSPACE_CORE_FILES,
  botScopedKey,
  formatBotWorkspaceBytes,
  isBotWorkspaceConflictError,
  isPermittedBotWorkspaceFilePath,
  mergeBotWorkspaceFileList,
} from "./bots.ts";
import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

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

describe("botListActivity", () => {
  const environmentId = EnvironmentId.make("env:local");
  const profile = makeProfile("bot:dev", "Dev", "project:bot:dev");
  const bot = aggregateBotSnapshots([{ environmentId, snapshot: emptySnapshot([profile], []) }])
    .bots[0]!;
  const home = {
    ...presentThreadShell(environmentId, {
      ...v2ThreadShell,
      projectId: profile.workspaceProjectId,
      latestRunId: RunId.make("run:home"),
      status: "completed",
    }),
    lastVisitedAt: "2026-06-19T23:58:00.000Z",
  };
  const side = {
    ...home,
    id: ThreadId.make("side"),
    latestRun: { ...home.latestRun!, completedAt: "2026-06-20T00:01:00.000Z" },
  };

  it("scopes home hints to the issuing environment and distinguishes omitted shells from removals", () => {
    const remote = EnvironmentId.make("env:remote");
    const [localBot, legacyBot] = aggregateBotSnapshots([
      {
        environmentId,
        snapshot: { ...emptySnapshot([], []), profiles: [{ ...profile, mainThreadId: home.id }] },
      },
      { environmentId: remote, snapshot: emptySnapshot([profile], []) },
    ]).bots;
    expect(localBot?.profile.mainThreadId).toBe(home.id);
    expect(legacyBot?.profile.mainThreadId).toBeUndefined();
    expect(canOpenBotMainThread(bot, home.id, null)).toBe(true);
    expect(canOpenBotMainThread(bot, home.id, home)).toBe(true);
    expect(canOpenBotMainThread(bot, home.id, { ...home, environmentId: remote })).toBe(false);
    expect(
      canOpenBotMainThread(bot, home.id, { ...home, projectId: ProjectId.make("bot:other") }),
    ).toBe(false);
    expect(canOpenBotMainThread(bot, home.id, { ...home, archivedAt: nowIso })).toBe(false);
    expect(canOpenBotMainThread(bot, home.id, { ...home, deletedAt: nowIso })).toBe(false);
    expect(canOpenBotMainThread(bot, ThreadId.make("bot-room:g:bot"), null)).toBe(false);
  });

  it("opens each unseen result in completion order and does not revive history on reconnect", () => {
    const history = [
      { ...side, id: ThreadId.make("never-opened"), lastVisitedAt: null },
      { ...side, id: ThreadId.make("bot-room:room:dev") },
      { ...side, id: ThreadId.make("bot-collab:work") },
      { ...side, environmentId: EnvironmentId.make("env:remote") },
    ];
    const readSide = { ...side, lastVisitedAt: side.latestRun.completedAt };
    const readHome = { ...home, lastVisitedAt: home.latestRun!.completedAt };
    const result = (threads: EnvironmentThreadShell[]) =>
      botListActivity(bot, threads, new Map()).result;
    expect(result([...history, home, side])?.threadId).toBe(side.id);
    expect(botListActivity(bot, [side], new Map()).avatarState).toBe("done");
    expect(botListActivity(bot, [readSide], new Map()).avatarState).toBe("idle");
    expect(
      getBotConversations(bot, [side, home], side.id).map((row) => row.result !== null),
    ).toEqual([false, true]);
    expect(result([...history, readSide, home])?.threadId).toBe(home.id);
    expect(result([...history, readSide, readHome])).toBeNull();
  });

  it("keeps a mixed legacy group out of bot membership and code edits scoped to Code", () => {
    const group = { id: "shared", name: "Launch" } as const;
    const direct = { ...home, group };
    const task = { ...side, projectId: ProjectId.make("project:code"), group };
    const room = { ...task, id: ThreadId.make("bot-room:room:dev") };
    const rows = [direct, task, room];
    expect(createListedThreadGroupsCache()([direct, room])).toEqual([]);
    expect(filterVisibleThreadListThreads(rows)).toEqual([task]);
    expect(threadGroupEditTargets(rows, group.id)).toEqual([task]);
    expect(getBotConversations(bot, rows).map((entry) => entry.shell.id)).toEqual([direct.id]);
  });

  it("keeps another conversation's result behind active work and approval requests", () => {
    const busy = { ...home, runtime: { ...home.runtime!, status: "running" as const } };
    expect(botListActivity(bot, [side, busy], new Map())).toMatchObject({
      working: true,
      avatarState: "working",
      result: null,
    });
    expect(
      botListActivity(bot, [side, { ...busy, hasPendingApprovals: true }], new Map()),
    ).toMatchObject({ alertCount: 1, avatarState: "alert", result: null });
    expect(
      botListActivity(bot, [side, { ...home, pendingGuestMessageCount: 1 }], new Map()),
    ).toMatchObject({
      avatarState: "notify",
      result: null,
    });
    const queued = { ...home, latestRun: { ...home.latestRun!, status: "queued" as const } };
    expect(botListActivity(bot, [side, queued], new Map())).toMatchObject({
      avatarState: "thinking",
      result: null,
    });
    const paused = { ...bot, profile: { ...profile, enabled: false } };
    expect(botListActivity(paused, [side], new Map())).toMatchObject({
      avatarState: "sleep",
      result: null,
    });
  });

  it("does not celebrate a failed, cancelled or interrupted turn over an older success", () => {
    for (const status of ["failed", "cancelled", "interrupted"] as const) {
      const last = { ...side, latestRun: { ...side.latestRun, status } };
      expect(botListActivity(bot, [last, home], new Map())).toMatchObject({
        avatarState: status === "failed" ? "error" : "idle",
        result: { threadId: last.id, status },
      });
    }
  });
});

describe("aggregateBotSnapshots", () => {
  it("merges cross-machine bidirectional collaborations by (targetEnvId, childThreadId) and preserves botId === null inbound records", () => {
    const envStudio = EnvironmentId.make("env:studio");
    const envMacbook = EnvironmentId.make("env:macbook");
    const botA = makeProfile("bot:commander", "Commander", "proj:bot-commander");
    const botB = makeProfile("bot:dev", "T3Code Dev", "proj:bot-dev");
    const collabThreadId = ThreadId.make("bot-collab:cross-1");
    const callerThreadId = ThreadId.make("th:studio-home");

    const studioRecord: BotDispatchedThreadSummary = {
      childThreadId: collabThreadId,
      botId: botA.id,
      rootThreadId: callerThreadId,
      targetProjectId: botB.workspaceProjectId,
      targetEnvironmentId: envMacbook,
      targetEnvironmentLabel: "MacBook Pro",
      title: "Commander → T3Code Dev: Fix wake bug",
      worktreePath: null,
      kind: "bot_collaboration",
      targetBotId: botB.id,
      targetBotName: botB.name,
      callerName: "Commander",
      callerBotId: botA.id,
      callerEnvironmentId: envStudio,
      callerEnvironmentLabel: "M4 Mac Studio",
      collaborationKind: "handoff",
      awaitingInput: false,
      hopDepth: 1,
      status: "running",
      createdAt: IsoDateTime.make("2026-12-10T12:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-12-10T12:01:00.000Z"),
    };

    // Receiving machine stores inbound cross-machine collaboration with botId === null and authoritative status.
    const macbookRecord: BotDispatchedThreadSummary = {
      childThreadId: collabThreadId,
      botId: null,
      rootThreadId: callerThreadId,
      targetProjectId: botB.workspaceProjectId,
      targetEnvironmentId: null,
      targetEnvironmentLabel: null,
      title: "Commander (M4 Mac Studio) → T3Code Dev: Fix wake bug",
      worktreePath: null,
      kind: "bot_collaboration",
      targetBotId: botB.id,
      targetBotName: botB.name,
      callerName: "Commander",
      callerBotId: botA.id,
      callerEnvironmentId: envStudio,
      callerEnvironmentLabel: "M4 Mac Studio",
      collaborationKind: "handoff",
      awaitingInput: true,
      hopDepth: 1,
      status: "running",
      createdAt: IsoDateTime.make("2026-12-10T12:00:01.000Z"),
      updatedAt: IsoDateTime.make("2026-12-10T12:02:00.000Z"),
    };

    const aggregated = aggregateBotSnapshots([
      {
        environmentId: envStudio,
        environmentLabel: "M4 Mac Studio",
        snapshot: emptySnapshot([botA], [studioRecord]),
      },
      {
        environmentId: envMacbook,
        environmentLabel: "MacBook Pro",
        snapshot: emptySnapshot([botB], [macbookRecord]),
      },
    ]);

    expect(aggregated.collaborationsByThreadKey.size).toBe(1);
    const canonical = aggregated.collaborationsByThreadKey.get(
      botScopedKey(envMacbook, collabThreadId),
    );
    expect(canonical).toBeDefined();
    expect(canonical?.callerName).toBe("Commander");
    expect(canonical?.callerBotAvatar).toEqual(botA.avatar);
    expect(canonical?.targetBotName).toBe("T3Code Dev");
    expect(canonical?.targetBotAvatar).toEqual(botB.avatar);
    expect(canonical?.callerEnvironmentLabel).toBe("M4 Mac Studio");
    expect(canonical?.targetEnvironmentLabel).toBe("MacBook Pro");
    expect(canonical?.awaitingInput).toBe(true);

    const scopedA = aggregated.bots.find((b) => b.profile.id === botA.id)!;
    const scopedB = aggregated.bots.find((b) => b.profile.id === botB.id)!;
    expect(scopedA.collaborations).toHaveLength(1);
    expect(scopedA.collaborations[0]?.direction).toBe("outbound");
    expect(scopedB.collaborations).toHaveLength(1);
    expect(scopedB.collaborations[0]?.direction).toBe("inbound");
    expect(scopedA.codingTasks).toHaveLength(0);
    expect(scopedB.codingTasks).toHaveLength(0);
  });

  it("filters workspace-internal temporary subagents out of codingTasks while keeping cross-project coding tasks", () => {
    const envId = EnvironmentId.make("env:local");
    const bot = makeProfile("bot:dev", "Dev Bot", "proj:bot-dev");

    const workspaceSubagent: BotDispatchedThreadSummary = {
      childThreadId: ThreadId.make("th:internal-subagent"),
      botId: bot.id,
      rootThreadId: ThreadId.make("th:bot-home"),
      targetProjectId: bot.workspaceProjectId,
      targetEnvironmentId: null,
      targetEnvironmentLabel: null,
      title: "Quick workspace research",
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
      status: "completed",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const crossProjectCodingTask: BotDispatchedThreadSummary = {
      ...workspaceSubagent,
      childThreadId: ThreadId.make("th:real-coding-task"),
      targetProjectId: ProjectId.make("proj:t3code"),
      title: "Fix multi-hop wake bug",
      status: "running",
    };

    const aggregated = aggregateBotSnapshots([
      {
        environmentId: envId,
        environmentLabel: "Local",
        snapshot: emptySnapshot([bot], [workspaceSubagent, crossProjectCodingTask]),
      },
    ]);

    const scoped = aggregated.bots[0]!;
    expect(scoped.codingTasks.map((t) => t.childThreadId)).toEqual([
      crossProjectCodingTask.childThreadId,
    ]);
    expect(scoped.collaborations).toHaveLength(0);

    const summary = {
      ...presentThreadShell(envId, {
        ...v2ThreadShell,
        id: crossProjectCodingTask.rootThreadId,
        projectId: bot.workspaceProjectId,
        latestRunId: RunId.make("summary"),
        status: "completed",
      }),
      lastVisitedAt: "2026-06-19T23:58:00.000Z",
    };
    const child = {
      ...summary,
      id: crossProjectCodingTask.childThreadId,
      projectId: crossProjectCodingTask.targetProjectId,
    };
    const byKey = new Map([[`${envId}:${child.id}`, child]]);
    expect(botListActivity(scoped, [summary, child], byKey).result).toBeNull();
    const settled = {
      ...scoped,
      dispatchedThreads: [{ ...crossProjectCodingTask, status: "completed" as const }],
    };
    expect(botListActivity(settled, [child], byKey).result).toBeNull();
    expect(botListActivity(settled, [summary, child], byKey).result?.threadId).toBe(summary.id);
  });

  it("preserves stored targetBotName for cross-machine collaborations even when target snapshot is absent", () => {
    const envStudio = EnvironmentId.make("env:studio");
    const envMacbook = EnvironmentId.make("env:macbook");
    const botA = makeProfile("bot:commander", "Commander", "proj:bot-commander");
    const remoteBotId = BotId.make("bot:b193316d-0f3b-4876-80ac-024730e8a52c");

    const studioRecord: BotDispatchedThreadSummary = {
      childThreadId: ThreadId.make("bot-collab:remote-only"),
      botId: botA.id,
      rootThreadId: ThreadId.make("th:studio-home"),
      targetProjectId: ProjectId.make("bot:remote"),
      targetEnvironmentId: envMacbook,
      targetEnvironmentLabel: "MacBook Pro",
      title: "Custom task title without arrow",
      worktreePath: null,
      kind: "bot_collaboration",
      targetBotId: remoteBotId,
      targetBotName: "T3Code Dev",
      callerName: "Commander",
      callerBotId: botA.id,
      callerEnvironmentId: envStudio,
      callerEnvironmentLabel: "M4 Mac Studio",
      collaborationKind: "handoff",
      awaitingInput: false,
      hopDepth: 1,
      status: "running",
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const aggregated = aggregateBotSnapshots([
      {
        environmentId: envStudio,
        environmentLabel: "M4 Mac Studio",
        snapshot: emptySnapshot([botA], [studioRecord]),
      },
    ]);

    const collab = aggregated.bots[0]?.collaborations[0];
    expect(collab?.targetBotName).toBe("T3Code Dev");
  });
});

describe("bot workspace file helpers", () => {
  it("permits only canonical core files and valid topic markdown slugs", () => {
    for (const coreFile of BOT_WORKSPACE_CORE_FILES) {
      expect(isPermittedBotWorkspaceFilePath(coreFile)).toBe(true);
    }
    expect(isPermittedBotWorkspaceFilePath("topics/memory-archive.md")).toBe(true);
    expect(isPermittedBotWorkspaceFilePath("topics/oncall_2026.md")).toBe(true);

    expect(isPermittedBotWorkspaceFilePath("../SOUL.md")).toBe(false);
    expect(isPermittedBotWorkspaceFilePath("topics/../SOUL.md")).toBe(false);
    expect(isPermittedBotWorkspaceFilePath("/etc/passwd")).toBe(false);
    expect(isPermittedBotWorkspaceFilePath("README.md")).toBe(false);
    expect(isPermittedBotWorkspaceFilePath("topics/nested/file.md")).toBe(false);
    expect(isPermittedBotWorkspaceFilePath("topics/UpperCase.md")).toBe(false);
    expect(isPermittedBotWorkspaceFilePath("SOUL.txt")).toBe(false);
  });

  it("merges existing workspace files with canonical core files and sorted topics", () => {
    const soulSha = BotSha256Hex.make("a".repeat(64));
    const topicBSha = BotSha256Hex.make("b".repeat(64));
    const topicASha = BotSha256Hex.make("c".repeat(64));
    const files: ReadonlyArray<BotWorkspaceFile> = [
      {
        relativePath: "SOUL.md",
        kind: "soul",
        content: "# Soul\n你好",
        sha256: soulSha,
        updatedAt: nowIso,
      },
      {
        relativePath: "topics/zeta.md",
        kind: "topic",
        content: "zeta",
        sha256: topicBSha,
        updatedAt: nowIso,
      },
      {
        relativePath: "topics/alpha.md",
        kind: "topic",
        content: "alpha",
        sha256: topicASha,
        updatedAt: nowIso,
      },
    ];

    const entries = mergeBotWorkspaceFileList(files);
    expect(entries.map((entry) => entry.relativePath)).toEqual([
      "SOUL.md",
      "IDENTITY.md",
      "MEMORY.md",
      "PREFERENCES.md",
      "topics/alpha.md",
      "topics/zeta.md",
    ]);
    expect(entries[0]).toMatchObject({
      relativePath: "SOUL.md",
      kind: "soul",
      exists: true,
      sha256: soulSha,
      byteLength: 13,
    });
    expect(entries[1]).toMatchObject({
      relativePath: "IDENTITY.md",
      kind: "identity",
      exists: false,
      sha256: null,
      byteLength: 0,
    });
    expect(entries[4]).toMatchObject({
      relativePath: "topics/alpha.md",
      kind: "topic",
      exists: true,
    });
  });

  it("detects BotError and nested conflict errors without throwing on cyclic objects", () => {
    expect(
      isBotWorkspaceConflictError(new BotError({ code: "conflict", message: "stale sha" })),
    ).toBe(true);
    expect(
      isBotWorkspaceConflictError({
        cause: { _tag: "BotWorkspaceError", code: "conflict" },
      }),
    ).toBe(true);
    expect(
      isBotWorkspaceConflictError(new BotError({ code: "validation", message: "bad path" })),
    ).toBe(false);
    expect(isBotWorkspaceConflictError(null)).toBe(false);

    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    expect(isBotWorkspaceConflictError(cyclic)).toBe(false);
  });

  it("formats UTF-8 byte sizes for workspace files", () => {
    expect(formatBotWorkspaceBytes("hello")).toBe("5 B");
    expect(formatBotWorkspaceBytes("你好")).toBe("6 B");
    expect(formatBotWorkspaceBytes("a".repeat(2048))).toBe("2.0 KB");
  });
});
