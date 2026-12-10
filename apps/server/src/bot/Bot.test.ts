import {
  BotBindingId,
  BotChannelId,
  BotDeliveryId,
  BotError,
  BotEscalationId,
  BotId,
  BotRoomId,
  BotRoomMessageId,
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
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, describe, it } from "@effect/vitest";
import { McpSchema, McpServer } from "effect/ai";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../persistence/Migrations.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as BotService from "./BotService.ts";
import {
  effectiveRuntimeModeCeiling,
  makeBotRouter,
  parseBotSlashCommand,
  resolveSenderTrust,
} from "./BotRouter.ts";
import * as BotStore from "./BotStore.ts";
import {
  MAX_BOT_COLLABORATION_HOPS,
  extractMentionedBots,
  formatBotCollaborationEnvelope,
  makeBotExecutionBridge,
  narrowRuntimeMode,
} from "./BotExecutionBridge.ts";
import {
  botRoomThreadId,
  buildRoomPrompt,
  resolveRoomTargetBots,
  selectDeltaRoomTranscript,
} from "./BotRoomCoordinator.ts";
import { extractRoleSummaryFromMarkdown, upsertMemorySectionEntry } from "./BotWorkspaceService.ts";
import {
  makeTelegramChannelAdapter,
  parseTelegramCallbackData,
  stripTelegramBotMention,
} from "./channels/telegram/TelegramAdapter.ts";
import {
  type BotChannelAdapter,
  type BotInboundMessage,
  formatSenderEnvelope,
  redactOutboundGroupText,
} from "./ChannelAdapter.ts";
import {
  extractFeishuMessageText,
  makeFeishuChannelAdapter,
} from "./channels/feishu/FeishuAdapter.ts";
import { buildFeishuFinalCard } from "./channels/feishu/FeishuCardRenderer.ts";
import {
  FEISHU_FRAME_METHOD_DATA,
  FeishuFrameAssembler,
  decodeFeishuFrame,
  encodeFeishuFrame,
  getFeishuHeader,
} from "./channels/feishu/FeishuProto.ts";

const makeTestLayer = () =>
  BotStore.layer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const makeNoopAdapter = (channelId: BotChannelId, sentTexts: Array<string>): BotChannelAdapter => ({
  channelId,
  start: () => Effect.void,
  testConnection: () => Effect.succeed({ ok: true, detail: "ok" }),
  sendText: (_target, text) =>
    Effect.sync(() => {
      sentTexts.push(text);
      return { messageId: `msg-${sentTexts.length}`, chatId: "chat-1" };
    }),
  startTurn: () => Effect.succeed({ messageId: "card-1", chatId: "chat-1" }),
  updateProgress: () => Effect.void,
  finishTurn: () => Effect.void,
  sendApprovalPrompt: () => Effect.succeed({ messageId: "appr-1", chatId: "chat-1" }),
  resolveApprovalPrompt: () => Effect.void,
  sendEscalationPrompt: () => Effect.succeed({ messageId: "esc-1", chatId: "chat-1" }),
});

describe("FeishuProto", () => {
  it("round-trips binary pbbp2 frames and reassembles chunks", () => {
    const payload = new TextEncoder().encode(JSON.stringify({ hello: "feishu" }));
    const encoded = encodeFeishuFrame({
      seqId: 42n,
      logId: 999n,
      service: 7,
      method: FEISHU_FRAME_METHOD_DATA,
      headers: [
        { key: "type", value: "event" },
        { key: "message_id", value: "m-1" },
      ],
      payloadEncoding: "",
      payloadType: "json",
      payload,
      logIdNew: "log-new-1",
    });
    const decoded = decodeFeishuFrame(encoded);
    assert.strictEqual(decoded.seqId, 42n);
    assert.strictEqual(decoded.logId, 999n);
    assert.strictEqual(decoded.service, 7);
    assert.strictEqual(decoded.method, FEISHU_FRAME_METHOD_DATA);
    assert.strictEqual(getFeishuHeader(decoded, "type"), "event");
    assert.strictEqual(decoded.logIdNew, "log-new-1");
    assert.deepStrictEqual(decoded.payload, payload);

    const assembler = new FeishuFrameAssembler();
    const part1 = {
      ...decoded,
      headers: [
        { key: "message_id", value: "chunked-1" },
        { key: "sum", value: "2" },
        { key: "seq", value: "0" },
      ],
      payload: new TextEncoder().encode('{"a":'),
    };
    const part2 = {
      ...decoded,
      headers: [
        { key: "message_id", value: "chunked-1" },
        { key: "sum", value: "2" },
        { key: "seq", value: "1" },
      ],
      payload: new TextEncoder().encode("123}"),
    };
    assert.strictEqual(assembler.push(part1, 1000), null);
    const merged = assembler.push(part2, 1050);
    assert.notStrictEqual(merged, null);
    assert.strictEqual(new TextDecoder().decode(merged!), '{"a":123}');
  });
});

describe("Feishu message parsing & redaction", () => {
  it("strips mention placeholders and extracts post rich text + images", () => {
    const textResult = extractFeishuMessageText(
      "text",
      JSON.stringify({ text: "@_user_1 帮我排查线上报错" }),
      [{ key: "@_user_1", name: "Bot" }],
    );
    assert.strictEqual(textResult.text, "帮我排查线上报错");

    const postResult = extractFeishuMessageText(
      "post",
      JSON.stringify({
        title: "Oncall 告警",
        content: [
          [
            { tag: "text", text: "日志如下：" },
            { tag: "img", image_key: "img_v2_abc" },
          ],
        ],
      }),
    );
    assert.strictEqual(postResult.text, "Oncall 告警\n日志如下：");
    assert.deepStrictEqual(postResult.imageKeys, ["img_v2_abc"]);
  });

  it("redacts tokens, JWTs, API keys, and DSN credentials for group output", () => {
    const raw =
      "Authorization: Bearer abcdefghijklmnop123456 token=sk_live_1234567890abcdef postgres://admin:secretpass@db.internal/app";
    const scrubbed = redactOutboundGroupText(raw);
    assert.isFalse(scrubbed.includes("abcdefghijklmnop123456"));
    assert.isFalse(scrubbed.includes("sk_live_1234567890abcdef"));
    assert.isFalse(scrubbed.includes("secretpass"));
  });

  it("truncates oversized markdown cards cleanly", () => {
    const { truncated, card } = buildFeishuFinalCard({
      status: "completed",
      text: "x".repeat(9_000),
      threadId: ThreadId.make("th-1"),
      durationMs: 2_300,
      modelLabel: "claude-sonnet",
    });
    assert.isTrue(truncated);
    assert.strictEqual((card.header as { template: string }).template, "green");
  });

  it("parses slash commands and builds sender trust envelopes", () => {
    assert.deepStrictEqual(parseBotSlashCommand("/model claude-sonnet"), {
      name: "model",
      arg: "claude-sonnet",
    });
    assert.deepStrictEqual(parseBotSlashCommand("/remember prefer pnpm"), {
      name: "remember",
      arg: "prefer pnpm",
    });
    assert.strictEqual(parseBotSlashCommand("hello world"), null);
    const envelope = formatSenderEnvelope({
      channelKind: "feishu",
      chatKind: "group",
      senderName: "Alice",
      senderId: "ou_123",
      trust: "guest",
      quotedText: "previous error",
      body: "please check",
    });
    assert.isTrue(envelope.includes("trust: guest"));
    assert.isTrue(envelope.includes("[quoted_message]"));
  });

  it("updates structured MEMORY.md sections while preserving manual notes and rolling caps", () => {
    const initial = "# Memory\n\n## Notes\n- [2026-12-08] Prefer concise Chinese replies.\n";
    const withNote = upsertMemorySectionEntry({
      markdown: initial,
      heading: "Notes",
      entry: "- [2026-12-09] Server repo is t3code.",
      mode: "append",
    });
    const withTask1 = upsertMemorySectionEntry({
      markdown: withNote,
      heading: "Recent Dispatched Tasks",
      entry: "- [2026-12-09] [completed] server · Task A: done",
      mode: "prepend",
      maxEntries: 2,
    });
    const withTask2 = upsertMemorySectionEntry({
      markdown: withTask1,
      heading: "Recent Dispatched Tasks",
      entry: "- [2026-12-09] [completed] server · Task B: done",
      mode: "prepend",
      maxEntries: 2,
    });
    const withTask3 = upsertMemorySectionEntry({
      markdown: withTask2,
      heading: "Recent Dispatched Tasks",
      entry: "- [2026-12-09] [completed] server · Task C: done",
      mode: "prepend",
      maxEntries: 2,
    });
    assert.isTrue(withTask3.includes("Prefer concise Chinese replies."));
    assert.isTrue(withTask3.includes("Server repo is t3code."));
    assert.isTrue(withTask3.includes("Task C"));
    assert.isTrue(withTask3.includes("Task B"));
    assert.isFalse(withTask3.includes("Task A"));
  });
});

describe("BotStore & BotRouter", () => {
  it.effect(
    "enforces dual idempotency, pairing code flow, group ceilings, and debounce coalescing",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const store = yield* BotStore.BotStore;
        const nowIso = IsoDateTime.make("2026-12-08T10:00:00.000Z");
        const botId = BotId.make("bot:test-1");
        const channelId = BotChannelId.make("ch:feishu-1");

        const profile = yield* store.upsertProfile({
          id: botId,
          name: "WorkBot",
          avatar: DEFAULT_BOT_AVATAR,
          workspaceProjectId: ProjectId.make("bot:test-1"),
          allowedProjectIds: [],
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("claude"),
            model: "claude-sonnet",
          },
          maxRuntimeMode: "full-access",
          systemPromptPrefix: null,
          tools: DEFAULT_BOT_TOOL_BINDING,
          dispatchPolicy: DEFAULT_BOT_DISPATCH_POLICY,
          sessionPolicy: { ...DEFAULT_BOT_SESSION_POLICY, inboundDebounceMs: 1_500 },
          quotaPolicy: DEFAULT_BOT_QUOTA_POLICY,
          enabled: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        const channel = yield* store.upsertChannel({
          id: channelId,
          botId: profile.id,
          kind: "feishu",
          name: "飞书机器人",
          enabled: true,
          config: {
            kind: "feishu",
            appId: "cli_test",
            connectionMode: "long_connection",
            domain: "feishu",
            accessPolicy: "pairing_allowlist",
            allowedUserIds: ["ou_owner"],
            allowedChatIds: ["oc_group_1"],
            groupRequireMention: true,
            groupMaxRuntimeMode: "approval-required",
            groupContextMessages: 15,
            groupApprovalRouting: "owner_dm",
            enableVoiceTranscription: true,
            mirrorClientTurns: true,
            busyMessageMode: "queue",
            hasAppSecret: true,
            hasEncryptKey: false,
          },
          webhookHookId: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        assert.strictEqual(resolveSenderTrust(channel, "ou_owner", "oc_dm", "direct"), "owner");
        assert.strictEqual(resolveSenderTrust(channel, "ou_other", "oc_group_1", "group"), "guest");
        assert.strictEqual(resolveSenderTrust(channel, "ou_stranger", "oc_dm", "direct"), "denied");
        assert.strictEqual(
          effectiveRuntimeModeCeiling({
            profileMax: "full-access",
            channel,
            chatKind: "group",
          }),
          "approval-required",
        );

        const sentTexts: Array<string> = [];
        const executedPrompts: Array<string> = [];
        const adapter = makeNoopAdapter(channelId, sentTexts);
        const scope = yield* Scope.make();

        const router = makeBotRouter({
          store,
          scope,
          hooks: {
            getAdapter: () => adapter,
            onSnapshotChanged: () => Effect.void,
            executeTurn: (exec) =>
              Effect.sync(() => {
                executedPrompts.push(exec.promptText);
              }),
            handleSlashCommand: () => Effect.void,
            handleAction: () => Effect.succeed({ accepted: true, message: "ok" }),
          },
        });

        // 1) Unknown user receives a 6-digit pairing code.
        const nowMs = yield* Clock.currentTimeMillis;
        const strangerMsg: BotInboundMessage = {
          channelId,
          eventId: "evt-1",
          messageId: "msg-1",
          conversationKey: "feishu:dm:ou_stranger",
          chatKind: "direct",
          chatId: "oc_stranger",
          sender: { id: "ou_stranger", displayName: "Stranger" },
          mentionedBot: true,
          text: "hi",
          attachments: [],
          replyContext: { chatId: "oc_stranger" },
          occurredAtMs: nowMs,
        };
        yield* router.handleInboundMessage(strangerMsg);
        assert.strictEqual(sentTexts.length, 1);
        assert.isTrue(sentTexts[0]!.includes("认领码："));
        const pendingPairings = yield* store.listPendingPairings();
        assert.strictEqual(pendingPairings.length, 1);

        // 2) Duplicate event_id is ignored idempotently.
        yield* router.handleInboundMessage(strangerMsg);
        assert.strictEqual(sentTexts.length, 1);

        // 3) Rapid-fire owner messages coalesce into 1 turn after 1500ms debounce.
        const ownerBase: Omit<BotInboundMessage, "eventId" | "messageId" | "text"> = {
          channelId,
          conversationKey: "feishu:dm:ou_owner",
          chatKind: "direct",
          chatId: "oc_owner",
          sender: { id: "ou_owner", displayName: "Owner" },
          mentionedBot: true,
          attachments: [],
          replyContext: { chatId: "oc_owner" },
          occurredAtMs: nowMs,
        };
        yield* router.handleInboundMessage({
          ...ownerBase,
          eventId: "evt-2",
          messageId: "msg-2",
          text: "第一句",
        });
        yield* router.handleInboundMessage({
          ...ownerBase,
          eventId: "evt-3",
          messageId: "msg-3",
          text: "第二句补充",
        });
        assert.strictEqual(executedPrompts.length, 0);
        yield* TestClock.adjust("1600 millis");
        assert.strictEqual(executedPrompts.length, 1);
        assert.isTrue(executedPrompts[0]!.includes("第一句\n第二句补充"));

        // 4) Streaming deliveries query supports startup crash recovery.
        const delId = BotDeliveryId.make("del:stuck-1");
        yield* store.recordDeliveryIfNew({
          id: delId,
          channelId,
          eventId: "evt-stuck",
          messageId: "msg-stuck",
          conversationKey: "feishu:dm:ou_owner",
          senderLabel: "Owner",
          threadId: ThreadId.make("th-stuck"),
          runId: RunId.make("run-stuck"),
          replyMessageId: "om_card_1",
          cardStatus: "streaming",
          outcome: "accepted",
          errorCode: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const stuck = yield* store.listStreamingDeliveries();
        assert.strictEqual(stuck.length, 1);
        assert.strictEqual(stuck[0]!.replyMessageId, "om_card_1");

        // 5) Dispatched logical family tree persistence.
        yield* store.upsertBinding({
          id: BotBindingId.make("bind:1"),
          botId: profile.id,
          channelId,
          conversationKey: "feishu:dm:ou_owner",
          threadId: ThreadId.make("th-root"),
          chatKind: "direct",
          displayLabel: "Owner",
          overrideProjectId: null,
          overrideEnvironmentId: null,
          overrideModelSelection: null,
          overrideRuntimeMode: null,
          replyContext: { chatId: "oc_owner" },
          mirrorClientTurns: true,
          turnCount: 1,
          lastActiveAt: nowIso,
          archivedAt: null,
        });
        yield* store.upsertDispatchedThread({
          childThreadId: ThreadId.make("th-child-fe"),
          botId: profile.id,
          channelId,
          bindingId: BotBindingId.make("bind:1"),
          rootThreadId: ThreadId.make("th-root"),
          targetProjectId: ProjectId.make("proj:fe"),
          targetEnvironmentId: null,
          targetEnvironmentLabel: null,
          title: null,
          worktreePath: "/tmp/wt-fe",
          kind: "coding",
          targetBotId: null,
          hopDepth: 0,
          status: "running",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const fetchedChild = yield* store.getDispatchedThread(ThreadId.make("th-child-fe"));
        assert.isTrue(Option.isSome(fetchedChild));
        if (Option.isSome(fetchedChild)) {
          assert.strictEqual(fetchedChild.value.rootThreadId, ThreadId.make("th-root"));
          assert.strictEqual(fetchedChild.value.kind, "coding");
        }

        yield* Scope.close(scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "surfaces Feishu HTTP 403 empty-body risk control headers without crashing on null JSON",
    () =>
      Effect.gen(function* () {
        const httpClient = yield* HttpClient.HttpClient;
        const adapter = makeFeishuChannelAdapter({
          channelId: BotChannelId.make("ch:feishu-403"),
          config: {
            kind: "feishu",
            appId: "cli_test_blocked",
            connectionMode: "long_connection",
            domain: "feishu",
            accessPolicy: "pairing_allowlist",
            allowedUserIds: [],
            allowedChatIds: [],
            groupRequireMention: true,
            groupMaxRuntimeMode: "approval-required",
            groupContextMessages: 10,
            groupApprovalRouting: "owner_dm",
            enableVoiceTranscription: true,
            mirrorClientTurns: true,
            busyMessageMode: "queue",
            hasAppSecret: true,
            hasEncryptKey: false,
          },
          secrets: { appSecret: "sec_test" },
          httpClient,
        });

        const result = yield* adapter.testConnection();
        assert.isFalse(result.ok);
        assert.isTrue(result.detail.includes("HTTP 403"));
        assert.isTrue(result.detail.includes("203.0.113.42"));
        assert.isTrue(result.detail.includes("Risk control blocked"));
      }).pipe(
        Effect.provide(
          FetchHttpClient.layer.pipe(
            Layer.provide(
              Layer.succeed(FetchHttpClient.Fetch, () =>
                Promise.resolve(
                  new Response("", {
                    status: 403,
                    headers: {
                      "x-lsc-code": "100000",
                      "x-lsc-decision": JSON.stringify({
                        actions: [
                          {
                            name: "ACCESS_CONTROL_ACTION_COMMON",
                            params: { code: 210001, msg: "Risk control blocked" },
                          },
                        ],
                      }),
                      "x-lsc-source-ip": "203.0.113.42",
                    },
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
  );
});

describe("Multi-bot collaboration & Home/Side chat guardrails", () => {
  it("narrows runtime modes without escalation, formats envelopes, and extracts role summaries", () => {
    assert.strictEqual(narrowRuntimeMode("full-access", "approval-required"), "approval-required");
    assert.strictEqual(
      narrowRuntimeMode("auto-accept-edits", "full-access", "auto"),
      "auto-accept-edits",
    );
    assert.strictEqual(narrowRuntimeMode("full-access", undefined), "full-access");

    const env = formatBotCollaborationEnvelope({
      fromName: "Oncall Assistant",
      kind: "handoff",
      trust: "guest",
      hopDepth: 2,
      maxHops: MAX_BOT_COLLABORATION_HOPS,
      body: "Inspect the DB lock.",
    });
    assert.strictEqual(
      env,
      "[bot_collaboration | from: Oncall Assistant | kind: handoff | trust: guest | hop: 2/3]\n\nInspect the DB lock.",
    );

    const summary = extractRoleSummaryFromMarkdown(
      "# Security Bot\n\nReviews OAuth and permission boundaries.\n\n## Rules\n- Never leak tokens.",
    );
    assert.isTrue(summary.includes("Reviews OAuth and permission boundaries."));
  });

  it.effect(
    "enforces hop limits, cycle prevention, quota caps, and runtime-mode intersection in askBot",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const store = yield* BotStore.BotStore;
        const scope = yield* Scope.make();
        const nowIso = IsoDateTime.make("2026-12-09T12:00:00.000Z");

        const mkProfile = (
          id: string,
          name: string,
          opts?: {
            readonly maxRuntimeMode?: "approval-required" | "auto-accept-edits" | "full-access";
            readonly enabled?: boolean;
            readonly maxConcurrentRuns?: number;
          },
        ) =>
          store.upsertProfile({
            id: BotId.make(id),
            name,
            avatar: DEFAULT_BOT_AVATAR,
            workspaceProjectId: ProjectId.make(`proj:${id}`),
            allowedProjectIds: [],
            defaultModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            maxRuntimeMode: opts?.maxRuntimeMode ?? "full-access",
            systemPromptPrefix: `${name} specialist`,
            tools: DEFAULT_BOT_TOOL_BINDING,
            dispatchPolicy: DEFAULT_BOT_DISPATCH_POLICY,
            sessionPolicy: DEFAULT_BOT_SESSION_POLICY,
            quotaPolicy: {
              ...DEFAULT_BOT_QUOTA_POLICY,
              maxConcurrentRuns: opts?.maxConcurrentRuns ?? 2,
            },
            enabled: opts?.enabled ?? true,
            createdAt: nowIso,
            updatedAt: nowIso,
          });

        const botA = yield* mkProfile("bot:a", "Oncall Bot", { maxRuntimeMode: "full-access" });
        const botB = yield* mkProfile("bot:b", "Security Bot", {
          maxRuntimeMode: "approval-required",
          maxConcurrentRuns: 1,
        });
        const botC = yield* mkProfile("bot:c", "DBA Bot", { maxRuntimeMode: "full-access" });
        const botDisabled = yield* mkProfile("bot:off", "Retired Bot", { enabled: false });

        const launchedCalls: Array<{
          readonly threadId: ThreadId;
          readonly projectId: ProjectId;
          readonly runtimeMode: string;
          readonly text: string;
        }> = [];
        const threadProjectById = new Map<ThreadId, ProjectId>([
          [ThreadId.make("th:bot-a-home"), botA.workspaceProjectId],
        ]);

        const bridge = makeBotExecutionBridge({
          store,
          workspace: {
            workspacePath: (id) => `/tmp/bot-test/${id}`,
            ensureWorkspace: (input) =>
              Effect.succeed({
                projectId: input.existingProjectId ?? ProjectId.make(`proj:${input.botId}`),
                workspaceRoot: `/tmp/bot-test/${input.botId}`,
              }),
            syncDispatchGuide: () => Effect.void,
            readRoleSummary: (p) => Effect.succeed(p.systemPromptPrefix ?? p.name),
            appendMemoryNote: () => Effect.void,
            recordDispatchedTaskMemory: () => Effect.void,
            recordSessionRolloverMemory: () => Effect.void,
          },
          threads: {
            getThreadShell: (id: ThreadId) => {
              const projectId = threadProjectById.get(id);
              return Effect.succeed(
                projectId === undefined
                  ? null
                  : {
                      id,
                      projectId,
                      title: "Thread",
                      deletedAt: null,
                      latestRunId: null,
                      worktreePath: null,
                      updatedAt: nowIso,
                    },
              );
            },
          } as never,
          launches: {
            launch: (input: {
              readonly threadId?: ThreadId;
              readonly projectId: ProjectId;
              readonly runtimeMode: string;
              readonly initialMessage?: { readonly text: string };
            }) =>
              Effect.sync(() => {
                const tid = input.threadId ?? ThreadId.make(`th:launched:${launchedCalls.length}`);
                threadProjectById.set(tid, input.projectId);
                launchedCalls.push({
                  threadId: tid,
                  projectId: input.projectId,
                  runtimeMode: input.runtimeMode,
                  text: input.initialMessage?.text ?? "",
                });
                return {
                  threadId: tid,
                  projection: { thread: { worktreePath: null } },
                };
              }),
          } as never,
          projections: {
            getThreadProjection: () => Effect.succeed(null),
          } as never,
          milestones: {} as never,
          projects: {} as never,
          providers: { getProviders: Effect.succeed([]) } as never,
          settings: { getSettings: Effect.succeed(null) } as never,
          managedPolicy: { document: null } as never,
          config: { attachmentsDir: "/tmp" } as never,
          fs: {} as never,
          path: {} as never,
          scope,
          getAdapter: () => undefined,
          onSnapshotChanged: () => Effect.void,
        });

        // 1. Bot A asks Bot B (by name): succeeds, narrows runtime mode to approval-required, records hop=1.
        const first = yield* bridge.askBot({
          callerThreadId: ThreadId.make("th:bot-a-home"),
          callerRuntimeMode: "full-access",
          targetBot: "security bot",
          kind: "question",
          message: "Check OAuth token scope",
          linkForThread: (tid) => `link:${tid}`,
        });
        assert.strictEqual(first.targetBotId, botB.id);
        assert.strictEqual(first.hopDepth, 1);
        assert.strictEqual(launchedCalls.length, 1);
        assert.strictEqual(launchedCalls[0]!.runtimeMode, "approval-required");
        assert.isTrue(launchedCalls[0]!.text.includes("from: Oncall Bot"));

        // Collaboration thread is excluded from Bot B's Home Chat candidates.
        const collabIds = yield* store.listCollaborationChildThreadIds(botB.id);
        assert.isTrue(collabIds.has(first.threadId));

        // 2. Concurrent quota cap (Bot B maxConcurrentRuns = 1): second concurrent call rejected.
        const quotaErr = yield* bridge
          .askBot({
            callerThreadId: ThreadId.make("th:bot-a-home"),
            callerRuntimeMode: "full-access",
            targetBot: botB.id,
            kind: "question",
            message: "Second simultaneous request",
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(quotaErr.code, "conflict");

        // 3. Self-call rejected.
        const selfErr = yield* bridge
          .askBot({
            callerThreadId: ThreadId.make("th:bot-a-home"),
            callerRuntimeMode: "full-access",
            targetBot: botA.id,
            kind: "question",
            message: "Ask myself",
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(selfErr.code, "validation");

        // 4. Disabled bot rejected.
        const disabledErr = yield* bridge
          .askBot({
            callerThreadId: ThreadId.make("th:bot-a-home"),
            callerRuntimeMode: "full-access",
            targetBot: botDisabled.id,
            kind: "question",
            message: "Wake retired bot",
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(disabledErr.code, "blocked_by_policy");

        // 5. Cycle prevention: Bot B (inside collaboration thread from Bot A) tries to call Bot A back -> rejected!
        const cycleErr = yield* bridge
          .askBot({
            callerThreadId: first.threadId,
            callerRuntimeMode: "approval-required",
            targetBot: botA.id,
            kind: "question",
            message: "Loop back to A",
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(cycleErr.code, "blocked_by_policy");
        assert.isTrue(cycleErr.message.includes("cycle"));

        // 6. Hop limit: Bot B -> Bot C succeeds at hop 2, and a seeded hop 3 thread cannot delegate to hop 4.
        const second = yield* bridge.askBot({
          callerThreadId: first.threadId,
          callerRuntimeMode: "approval-required",
          targetBot: botC.id,
          kind: "handoff",
          message: "Check DB indexes",
          linkForThread: (tid) => `link:${tid}`,
        });
        assert.strictEqual(second.hopDepth, 2);

        const botD = yield* mkProfile("bot:d", "Infra Bot");
        const third = yield* bridge.askBot({
          callerThreadId: second.threadId,
          callerRuntimeMode: "approval-required",
          targetBot: botD.id,
          kind: "question",
          message: "Check node memory",
          linkForThread: (tid) => `link:${tid}`,
        });
        assert.strictEqual(third.hopDepth, 3);

        const botE = yield* mkProfile("bot:e", "Release Bot");
        const hopErr = yield* bridge
          .askBot({
            callerThreadId: third.threadId,
            callerRuntimeMode: "approval-required",
            targetBot: botE.id,
            kind: "question",
            message: "Too deep",
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(hopErr.code, "blocked_by_policy");
        assert.isTrue(hopErr.message.includes("hop limit"));

        yield* Scope.close(scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "wires t3_bot_list and t3_bot_ask through McpHttpServer.layerBotToolkit with caller scope & error mapping",
    () =>
      Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        assert.isTrue(server.tools.some(({ tool }) => tool.name === "t3_bot_list"));
        assert.isTrue(server.tools.some(({ tool }) => tool.name === "t3_bot_ask"));

        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("env:bot-test"),
          requestNamespace: "bot-mcp-session",
          thread: {
            threadId: ThreadId.make("th:caller"),
            providerSessionId: "bot-mcp-session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration"]),
        };
        const mcpClient = McpSchema.McpServerClient.of({
          clientId: 1,
          protocolVersion: "2025-06-18",
          clientCapabilities: {},
          clientInfo: { name: "t3-code", version: "1" },
          initializePayload: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "t3-code", version: "1" },
          },
          getClient: Effect.die("unused"),
        });

        const listRes = yield* server
          .callTool({ name: "t3_bot_list", arguments: {} })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          );
        assert.isFalse(listRes.isError === true);
        const listData = listRes.structuredContent as {
          readonly currentBotId: string | null;
          readonly bots: ReadonlyArray<{ readonly name: string }>;
        };
        assert.strictEqual(listData.currentBotId, "bot:a");
        assert.strictEqual(listData.bots[0]?.name, "Security Bot");

        const askRes = yield* server
          .callTool({
            name: "t3_bot_ask",
            arguments: {
              targetBot: "Security Bot",
              kind: "handoff",
              message: "Audit this diff",
            },
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          );
        assert.isFalse(askRes.isError === true);
        const askData = askRes.structuredContent as {
          readonly targetBotName: string;
          readonly hopDepth: number;
          readonly status: string;
        };
        assert.strictEqual(askData.targetBotName, "Security Bot");
        assert.strictEqual(askData.hopDepth, 1);
        assert.strictEqual(askData.status, "running");

        const deniedRes = yield* server
          .callTool({
            name: "t3_bot_ask",
            arguments: {
              targetBot: "Cycle Bot",
              message: "Loop",
            },
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          );
        assert.isTrue(deniedRes.isError === true);
      }).pipe(
        Effect.provide(
          McpHttpServer.layerBotToolkit.pipe(
            Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
            Layer.provide(NodeCrypto.layer),
            Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
            Layer.provide(
              Layer.mock(BotService.BotService)({
                listBotsForMcp: () =>
                  Effect.succeed({
                    currentBotId: BotId.make("bot:a"),
                    bots: [
                      {
                        botId: BotId.make("bot:b"),
                        name: "Security Bot",
                        enabled: true,
                        isSelf: false,
                        roleSummary: "Reviews OAuth and permissions",
                        model: "codex/gpt-5.4",
                        maxRuntimeMode: "approval-required",
                        connectedChannels: 0,
                        workspaceProjectId: ProjectId.make("proj:bot-b"),
                      },
                    ],
                  }),
                askBot: (input) =>
                  input.targetBot === "Cycle Bot"
                    ? Effect.fail(
                        new BotError({
                          code: "blocked_by_policy",
                          message: "Collaboration cycle detected.",
                        }),
                      )
                    : Effect.succeed({
                        targetBotId: BotId.make("bot:b"),
                        targetBotName: "Security Bot",
                        threadId: ThreadId.make("bot-collab:1"),
                        link: input.linkForThread(ThreadId.make("bot-collab:1"), "Audit"),
                        kind: input.kind,
                        hopDepth: 1,
                        status: "running" as const,
                        next: "End your turn; do not poll.",
                      }),
              }),
            ),
          ),
        ),
      ),
  );
});

describe("TelegramAdapter, BotRoomCoordinator & self-contained BotStore", () => {
  it("strips @botUsername mentions and parses compact Telegram callback payloads", () => {
    assert.strictEqual(
      stripTelegramBotMention("@MyT3Bot check the logs please", "myt3bot"),
      "check the logs please",
    );
    assert.deepStrictEqual(parseTelegramCallbackData("ap|a|th-1|req-1"), {
      kind: "approval",
      threadId: ThreadId.make("th-1"),
      requestId: RuntimeRequestId.make("req-1"),
      decision: "accept",
    });
    assert.deepStrictEqual(parseTelegramCallbackData("es|r|esc-9"), {
      kind: "escalation",
      escalationId: BotEscalationId.make("esc-9"),
      decision: "reject",
    });
    assert.strictEqual(parseTelegramCallbackData("invalid"), null);
  });

  it.effect("verifies Telegram Bot API getMe response via mocked HttpClient", () =>
    Effect.gen(function* () {
      const mockClient = HttpClient.make((request) =>
        Effect.succeed({
          status: 200,
          headers: {},
          text: Effect.succeed(
            JSON.stringify({
              ok: true,
              result: { id: 99, is_bot: true, first_name: "T3", username: "t3_demo_bot" },
            }),
          ),
          request,
        } as never),
      );
      const adapter = makeTelegramChannelAdapter({
        channelId: BotChannelId.make("ch:tg-1"),
        config: {
          kind: "telegram",
          botUsername: null,
          apiBaseUrl: "https://api.telegram.org",
          accessPolicy: "pairing_allowlist",
          allowedUserIds: [],
          allowedChatIds: [],
          groupRequireMention: true,
          groupMaxRuntimeMode: "approval-required",
          groupApprovalRouting: "owner_dm",
          mirrorClientTurns: true,
          busyMessageMode: "queue",
          hasBotToken: true,
        },
        secrets: { botToken: "123:secret" },
        httpClient: mockClient,
      });
      const result = yield* adapter.testConnection();
      assert.isTrue(result.ok);
      assert.isTrue(result.detail.includes("@t3_demo_bot"));
    }),
  );

  it("routes @Bot mentions in parallel, falls back to default responder, and bounds auto-relay", () => {
    const now = IsoDateTime.make("2026-12-09T00:00:00.000Z");
    const makeProfile = (id: string, name: string) => ({
      id: BotId.make(id),
      name,
      avatar: DEFAULT_BOT_AVATAR,
      workspaceProjectId: ProjectId.make(`bot:${id}`),
      allowedProjectIds: [],
      defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      maxRuntimeMode: "full-access" as const,
      systemPromptPrefix: null,
      tools: DEFAULT_BOT_TOOL_BINDING,
      dispatchPolicy: DEFAULT_BOT_DISPATCH_POLICY,
      sessionPolicy: DEFAULT_BOT_SESSION_POLICY,
      quotaPolicy: DEFAULT_BOT_QUOTA_POLICY,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    const oncall = makeProfile("bot:oncall", "Oncall");
    const reviewer = makeProfile("bot:reviewer", "Reviewer");
    const room = {
      id: BotRoomId.make("room:war"),
      name: "War Room",
      memberBotIds: [oncall.id, reviewer.id],
      defaultBotId: oncall.id,
      groupSoul: null,
      maxRelayHops: 2,
      createdAt: now,
      updatedAt: now,
    };

    assert.deepStrictEqual(
      extractMentionedBots("Ask @Reviewer and @Oncall to check", [oncall, reviewer]).map(
        (p) => p.id,
      ),
      [reviewer.id, oncall.id],
    );
    assert.deepStrictEqual(
      resolveRoomTargetBots({
        text: "Please check latency @Reviewer @Oncall",
        memberProfiles: [oncall, reviewer],
        room,
      }).map((p) => p.id),
      [reviewer.id, oncall.id],
    );
    assert.deepStrictEqual(
      resolveRoomTargetBots({
        text: "General status update?",
        memberProfiles: [oncall, reviewer],
        room,
      }).map((p) => p.id),
      [oncall.id],
    );
    // Auto-relay from a bot reply only triggers when another bot is explicitly mentioned.
    assert.deepStrictEqual(
      resolveRoomTargetBots({
        text: "Looks good to me.",
        memberProfiles: [oncall, reviewer],
        room,
        excludeBotId: oncall.id,
      }),
      [],
    );
    assert.deepStrictEqual(
      resolveRoomTargetBots({
        text: "Handing off to @Reviewer for audit.",
        memberProfiles: [oncall, reviewer],
        room,
        excludeBotId: oncall.id,
      }).map((p) => p.id),
      [reviewer.id],
    );

    // Persistent thread id + delta transcript & follow-up prompt compactness
    assert.strictEqual(botRoomThreadId(room.id, oncall.id), "bot-room:room:war:bot:oncall");
    const history = [
      {
        id: BotRoomMessageId.make("m1"),
        roomId: room.id,
        senderKind: "user" as const,
        senderBotId: null,
        senderLabel: "You",
        text: "First question",
        dispatchedThreadId: null,
        status: "completed" as const,
        hopDepth: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: BotRoomMessageId.make("m2"),
        roomId: room.id,
        senderKind: "bot" as const,
        senderBotId: oncall.id,
        senderLabel: "Oncall",
        text: "First answer",
        dispatchedThreadId: botRoomThreadId(room.id, oncall.id),
        status: "completed" as const,
        hopDepth: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: BotRoomMessageId.make("m3"),
        roomId: room.id,
        senderKind: "bot" as const,
        senderBotId: reviewer.id,
        senderLabel: "Reviewer",
        text: "Reviewer follow-up",
        dispatchedThreadId: botRoomThreadId(room.id, reviewer.id),
        status: "completed" as const,
        hopDepth: 1,
        createdAt: now,
        updatedAt: now,
      },
    ];
    const delta = selectDeltaRoomTranscript(history, oncall.id);
    assert.deepStrictEqual(
      delta.map((m) => m.id),
      [BotRoomMessageId.make("m3")],
    );
    const initialPrompt = buildRoomPrompt({
      room,
      memberProfiles: [oncall, reviewer],
      targetProfile: oncall,
      recentMessages: history,
      speakerLabel: "User",
      body: "Next question",
      hopDepth: 0,
      isFollowup: false,
    });
    assert.isTrue(initialPrompt.includes("[room_rules]"));
    const followupPrompt = buildRoomPrompt({
      room,
      memberProfiles: [oncall, reviewer],
      targetProfile: oncall,
      recentMessages: history,
      speakerLabel: "User",
      body: "Next question",
      hopDepth: 0,
      isFollowup: true,
    });
    assert.isFalse(followupPrompt.includes("[room_rules]"));
    assert.isTrue(followupPrompt.includes("Reviewer follow-up"));
    assert.isFalse(followupPrompt.includes("First question"));
  });

  it.effect(
    "bootstraps BotStore schema without upstream migrations and persists rooms + nullable botId",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const now = IsoDateTime.make("2026-12-09T00:00:00.000Z");
        // Non-bot caller persistence (botId === null) must succeed without foreign-key error.
        yield* store.upsertDispatchedThread({
          childThreadId: ThreadId.make("bot-collab:nonbot-1"),
          botId: null,
          channelId: null,
          bindingId: null,
          rootThreadId: ThreadId.make("coding-thread:1"),
          targetProjectId: ProjectId.make("bot:target"),
          targetEnvironmentId: null,
          targetEnvironmentLabel: null,
          title: null,
          worktreePath: null,
          kind: "bot_collaboration",
          targetBotId: BotId.make("bot:target"),
          hopDepth: 1,
          status: "running",
          createdAt: now,
          updatedAt: now,
        });
        const loaded = yield* store.getDispatchedThread(ThreadId.make("bot-collab:nonbot-1"));
        assert.isTrue(Option.isSome(loaded));
        assert.strictEqual(Option.getOrThrow(loaded).botId, null);

        // Room & message CRUD
        const room = yield* store.upsertRoom({
          id: BotRoomId.make("room:1"),
          name: "War Room",
          memberBotIds: [BotId.make("bot:a"), BotId.make("bot:b")],
          defaultBotId: BotId.make("bot:a"),
          groupSoul: "Coordinate cleanly.",
          maxRelayHops: 2,
          createdAt: now,
          updatedAt: now,
        });
        assert.strictEqual(room.name, "War Room");

        const persistentThread = botRoomThreadId(room.id, BotId.make("bot:a"));
        yield* store.upsertRoomMessage({
          id: BotRoomMessageId.make("rmsg:0"),
          roomId: room.id,
          senderKind: "user",
          senderBotId: null,
          senderLabel: "You",
          text: "First question",
          dispatchedThreadId: null,
          status: "completed",
          hopDepth: 0,
          createdAt: now,
          updatedAt: now,
        });
        yield* store.upsertRoomMessage({
          id: BotRoomMessageId.make("rmsg:1"),
          roomId: room.id,
          senderKind: "bot",
          senderBotId: BotId.make("bot:a"),
          senderLabel: "Alpha",
          text: "First completed reply",
          dispatchedThreadId: persistentThread,
          status: "completed",
          hopDepth: 0,
          createdAt: now,
          updatedAt: now,
        });
        yield* store.upsertRoomMessage({
          id: BotRoomMessageId.make("rmsg:2"),
          roomId: room.id,
          senderKind: "bot",
          senderBotId: BotId.make("bot:a"),
          senderLabel: "Alpha",
          text: "",
          dispatchedThreadId: persistentThread,
          status: "running",
          hopDepth: 1,
          createdAt: IsoDateTime.make("2026-12-09T00:01:00.000Z"),
          updatedAt: IsoDateTime.make("2026-12-09T00:01:00.000Z"),
        });
        const ordered = yield* store.listRoomMessages(room.id, 10);
        assert.deepStrictEqual(
          ordered.map((m) => m.id),
          [
            BotRoomMessageId.make("rmsg:0"),
            BotRoomMessageId.make("rmsg:1"),
            BotRoomMessageId.make("rmsg:2"),
          ],
        );
        const byThread = yield* store.getRoomMessageByDispatchedThread(persistentThread);
        assert.isTrue(Option.isSome(byThread));
        assert.strictEqual(Option.getOrThrow(byThread).id, BotRoomMessageId.make("rmsg:2"));
        assert.strictEqual(Option.getOrThrow(byThread).hopDepth, 1);
        const roomThreadIds = yield* store.listRoomDispatchedThreadIds(room.id);
        assert.deepStrictEqual(roomThreadIds, [persistentThread]);

        const deleted = yield* store.deleteRoom(room.id);
        assert.isTrue(deleted);
        const msgsAfterDelete = yield* store.listRoomMessages(room.id, 10);
        assert.strictEqual(msgsAfterDelete.length, 0);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "tracks and reconciles cross-machine remoteChild subagents in bot_dispatched_threads",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const scope = yield* Scope.make();
        const nowIso = IsoDateTime.make("2026-12-10T02:00:00.000Z");
        const nowDt = yield* DateTime.now;
        const botId = BotId.make("bot:remote-dispatch");
        const workspaceProjectId = ProjectId.make("bot-ws:remote-dispatch");
        const rootThreadId = ThreadId.make("th:bot-remote-root");
        const remoteEnvId = EnvironmentId.make("env-mac-studio");
        const remoteChildThreadId = ThreadId.make("th:remote-studio-1");

        yield* store.upsertProfile({
          id: botId,
          name: "DataAgent Oncall",
          avatar: DEFAULT_BOT_AVATAR,
          workspaceProjectId,
          allowedProjectIds: [],
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-6.1-sol",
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

        let snapshotCount = 0;
        const memoryRecords: Array<{ readonly projectName: string; readonly title: string }> = [];
        const domainQueue = yield* Queue.unbounded<unknown>();
        const remoteSubagentCompleted = {
          id: "node:sub-1",
          threadId: rootThreadId,
          runId: null,
          parentNodeId: "node:root",
          origin: "app_owned",
          createdBy: "agent",
          driver: "codex",
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerThreadId: null,
          childThreadId: null,
          remoteChild: {
            environmentId: remoteEnvId,
            threadId: remoteChildThreadId,
            label: "M4 Mac Studio",
            title: "查询关联机器系统配置",
          },
          nativeTaskRef: null,
          prompt: "Check system configuration",
          title: "查询关联机器系统配置",
          model: null,
          status: "completed",
          result: "macOS 27.0.1, Apple M4 Max",
          startedAt: nowDt,
          completedAt: nowDt,
          updatedAt: nowDt,
          promptOmitted: false,
          resultOmitted: false,
        };

        const bridge = makeBotExecutionBridge({
          store,
          workspace: {
            ensureWorkspace: () =>
              Effect.succeed({ projectId: workspaceProjectId, cwd: "/tmp/ws" }),
            recordDispatchedTaskMemory: (rec: {
              readonly projectName: string;
              readonly title: string;
            }) =>
              Effect.sync(() => {
                memoryRecords.push(rec);
              }),
          } as never,
          threads: {
            getThreadShell: (tid: ThreadId) =>
              Effect.succeed(
                tid === rootThreadId
                  ? {
                      id: rootThreadId,
                      projectId: workspaceProjectId,
                      title: "DataAgent Oncall",
                      deletedAt: null,
                      latestRunId: null,
                      worktreePath: null,
                      updatedAt: nowIso,
                    }
                  : null,
              ),
            streamDomainEvents: Stream.fromQueue(domainQueue),
          } as never,
          launches: {} as never,
          projections: {
            listActiveThreads: (projectId: ProjectId) =>
              Effect.succeed(
                projectId === workspaceProjectId ? [{ id: rootThreadId, updatedAt: nowDt }] : [],
              ),
            getThreadProjection: (tid: ThreadId) =>
              Effect.succeed(
                tid === rootThreadId
                  ? {
                      thread: { id: rootThreadId, deletedAt: null },
                      subagents: [remoteSubagentCompleted],
                    }
                  : null,
              ),
          } as never,
          milestones: { subscribe: () => Effect.succeed(Stream.empty) } as never,
          projects: {} as never,
          providers: { getProviders: Effect.succeed([]) } as never,
          settings: { getSettings: Effect.succeed(null) } as never,
          managedPolicy: { document: null } as never,
          config: { attachmentsDir: "/tmp" } as never,
          fs: {} as never,
          path: {} as never,
          scope,
          getAdapter: () => undefined,
          onSnapshotChanged: () =>
            Effect.sync(() => {
              snapshotCount += 1;
            }),
        });

        // 1. Backfill via startup reconciliation picks up remoteChild subagent without falsely cancelling it.
        yield* bridge.reconcileRunningDispatchedThreads();
        const backfilled = yield* store.getDispatchedThread(remoteChildThreadId);
        assert.isTrue(Option.isSome(backfilled));
        if (Option.isSome(backfilled)) {
          assert.strictEqual(backfilled.value.botId, botId);
          assert.strictEqual(backfilled.value.targetEnvironmentId, remoteEnvId);
          assert.strictEqual(backfilled.value.targetEnvironmentLabel, "M4 Mac Studio");
          assert.strictEqual(backfilled.value.title, "查询关联机器系统配置");
          assert.strictEqual(backfilled.value.status, "completed");
        }

        // 2. Live subagent.updated stream tracks running -> completed and records MEMORY.md.
        yield* bridge.startEventListeners();
        yield* Effect.yieldNow;
        const liveRemoteChildId = ThreadId.make("th:remote-studio-2");
        yield* Queue.offer(domainQueue, {
          type: "subagent.updated",
          threadId: rootThreadId,
          payload: {
            ...remoteSubagentCompleted,
            id: "node:sub-2",
            title: "部署测试服务",
            status: "running",
            completedAt: null,
            result: null,
            remoteChild: {
              environmentId: remoteEnvId,
              threadId: liveRemoteChildId,
              label: "M4 Mac Studio",
              title: "部署测试服务",
            },
          },
        });
        for (let i = 0; i < 6; i += 1) yield* Effect.yieldNow;
        const liveRunning = yield* store.getDispatchedThread(liveRemoteChildId);
        assert.isTrue(Option.isSome(liveRunning));
        assert.strictEqual(Option.getOrThrow(liveRunning).status, "running");

        yield* Queue.offer(domainQueue, {
          type: "subagent.updated",
          threadId: rootThreadId,
          payload: {
            ...remoteSubagentCompleted,
            id: "node:sub-2",
            title: "部署测试服务",
            status: "completed",
            result: "Service deployed cleanly",
            remoteChild: {
              environmentId: remoteEnvId,
              threadId: liveRemoteChildId,
              label: "M4 Mac Studio",
              title: "部署测试服务",
            },
          },
        });
        for (let i = 0; i < 6; i += 1) yield* Effect.yieldNow;
        const liveDone = yield* store.getDispatchedThread(liveRemoteChildId);
        assert.isTrue(Option.isSome(liveDone));
        assert.strictEqual(Option.getOrThrow(liveDone).status, "completed");
        assert.isTrue(snapshotCount >= 2);
        assert.strictEqual(memoryRecords.length, 1);
        assert.strictEqual(memoryRecords[0]!.projectName, "M4 Mac Studio");
        assert.strictEqual(memoryRecords[0]!.title, "部署测试服务");

        yield* Scope.close(scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );
});
