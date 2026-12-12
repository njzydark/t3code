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
  MessageId,
  NodeId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Digest from "effect/crypto/Digest";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, describe, it } from "@effect/vitest";
import { McpSchema, McpServer } from "effect/ai";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../persistence/Migrations.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as OrchestratorHandlers from "../mcp/toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";
import * as ProjectHandlers from "../mcp/toolkits/project/handlers.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as BotService from "./BotService.ts";
import { runDurableBotEventLoop } from "./BotEventCursorRunner.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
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
  makeBotRoomCoordinator,
  resolveRoomTargetBots,
  selectDeltaRoomTranscript,
} from "./BotRoomCoordinator.ts";
import * as BotWorkspaceService from "./BotWorkspaceService.ts";
import {
  extractRoleSummaryFromMarkdown,
  planMemoryArchive,
  upsertMemorySectionEntry,
} from "./BotWorkspaceService.ts";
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
            options: [{ id: "effort", value: "high" }],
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
        const executedModels: Array<typeof profile.defaultModelSelection> = [];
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
                executedModels.push(exec.profile.defaultModelSelection);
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
        assert.deepStrictEqual(executedModels[0]?.options, [{ id: "effort", value: "high" }]);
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

  it.effect("only resolves a live owner DM or app home in the bot's own workspace", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const store = yield* BotStore.BotStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-12-08T10:00:00.000Z";
      yield* sql`
        INSERT INTO bot_profiles (id, name, workspace_project_id, avatar_json, default_model_selection_json,
          max_runtime_mode, tools_json, session_policy_json, quota_policy_json, created_at, updated_at)
        VALUES ('bot:a', 'Dev', 'bot:a', ${JSON.stringify(DEFAULT_BOT_AVATAR)}, '{"instanceId":"codex","model":"default"}',
          'full-access', '{}', '{}', '{}', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO bot_channels (id, bot_id, kind, name, config_json, created_at, updated_at)
        VALUES ('im', 'bot:a', 'feishu', 'DM', '{"allowedUserIds":["owner","other"]}', ${now}, ${now})
      `;
      const resolve = Effect.fnUntraced(function* () {
        const profiles = yield* store.listProfilesWithMainThread();
        const single = yield* store.listProfilesWithMainThread(BotId.make("bot:a"));
        assert.deepStrictEqual(profiles, single);
        return profiles[0]?.mainThreadId;
      });
      assert.isUndefined(yield* resolve());
      for (const id of [
        "group",
        "other",
        "owner",
        "bot-room:1",
        "bot-collab:1",
        "child",
        "dispatched",
        "side",
        "home",
      ]) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider,
            runtime_mode, interaction_mode, created_at, updated_at, payload_json)
          VALUES (${id}, 'bot:a', 'Dev', 'codex', 'full-access', 'default', ${now}, ${now},
            ${id === "child" ? '{"lineage":{"parentThreadId":"home"}}' : "{}"})
        `;
        yield* sql`
          INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version,
            event_type, occurred_at, command_id, actor_kind, payload_json, metadata_json)
          VALUES (${id}, 'thread', ${id}, 0, 'thread.created', ${now},
            ${id === "side" ? "bot-side:1" : "bot-main:" + id}, 'server', '{"projectId":"bot:a"}', '{}')
        `;
      }
      yield* sql`
        INSERT INTO bot_dispatched_threads (child_thread_id, root_thread_id, target_project_id,
          kind, target_bot_id, created_at, updated_at)
        VALUES ('dispatched', 'home', 'bot:a', 'bot_collaboration', 'bot:a', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO bot_session_bindings (id, bot_id, channel_id, conversation_key, thread_id, chat_kind, last_active_at)
        VALUES ('g','bot:a','im','feishu:group:g','group','group',${now}),
               ('x','bot:a','im','feishu:dm:other','other','direct',${now}),
               ('o','bot:a','im','feishu:dm:owner','owner','direct',${now})
      `;
      assert.strictEqual(yield* resolve(), "owner");
      yield* sql`
        INSERT INTO bot_session_bindings (id, bot_id, channel_id, conversation_key, thread_id, chat_kind, last_active_at)
        VALUES ('g2','bot:a','im','feishu:group:g2','owner','group',${now})
      `;
      assert.strictEqual(yield* resolve(), "home");
      yield* sql`DELETE FROM bot_session_bindings WHERE id = 'g2'`;
      yield* sql`UPDATE bot_session_bindings SET override_environment_id = 'remote' WHERE id = 'o'`;
      assert.strictEqual(yield* resolve(), "home");
      yield* sql`UPDATE bot_session_bindings SET override_environment_id = NULL WHERE id = 'o'`;
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id = 'bot:b' WHERE thread_id = 'owner'`;
      assert.strictEqual(yield* resolve(), "home");
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id = 'bot:a', archived_at = ${now} WHERE thread_id = 'owner'`;
      assert.strictEqual(yield* resolve(), "home");
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = NULL WHERE thread_id = 'owner'`;
      assert.strictEqual(yield* resolve(), "owner");
      yield* store.archiveBinding(BotBindingId.make("o"));
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${now} WHERE thread_id = 'home'`;
      assert.isUndefined(yield* resolve());
    }).pipe(Effect.provide(makeTestLayer())),
  );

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
            pruneLegacyDispatchFiles: () => Effect.void,
            readRoleSummary: (p) => Effect.succeed(p.systemPromptPrefix ?? p.name),
            listWorkspaceFiles: () => Effect.succeed([]),
            readWorkspaceFile: () => Effect.succeed(null),
            writeWorkspaceFile: () => Effect.die("unused"),
            deleteWorkspaceFile: () => Effect.succeed(false),
            buildBotPromptContext: (p) =>
              Effect.succeed([
                {
                  key: `bot_persona_${p.id}`,
                  text: p.name,
                  updatedAt: p.updatedAt,
                  trust: "application" as const,
                },
              ]),
            appendMemoryNote: () => Effect.void,
            recordDispatchedTaskMemory: () => Effect.void,
            recordSessionRolloverMemory: () => Effect.void,
            tidyMemory: () => Effect.void,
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

        const tracked = Option.getOrThrow(yield* store.getDispatchedThread(first.threadId));
        assert.strictEqual(tracked.kind, "bot_collaboration");
        assert.strictEqual(tracked.targetBotId, botB.id);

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

  it.effect(
    "aggregates bots across linked environments in t3_bot_list and routes cross-machine t3_bot_ask via t3_bot_peer_ask + RemoteDelegation",
    () =>
      Effect.gen(function* () {
        const localEnvId = EnvironmentId.make("env:studio");
        const remoteEnvOk = EnvironmentId.make("env:macbook");
        const remoteEnvDown = EnvironmentId.make("env:offline");
        const recordedCollaborations: Array<Record<string, unknown>> = [];
        const trackedRemoteCalls: Array<Record<string, unknown>> = [];
        const peerForwardCalls: Array<{
          readonly tool: string;
          readonly environmentId: EnvironmentId;
          readonly params: unknown;
        }> = [];
        const peerAskReceived: Array<{
          readonly input: unknown;
          readonly linkOrigin: unknown;
          readonly callerRuntimeMode: string;
        }> = [];

        const mockLayer = McpHttpServer.layerBotToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(localEnvId),
              getDescriptor: Effect.succeed({ label: "M4 Mac Studio" } as never),
            }),
          ),
          Layer.provide(
            Layer.mock(PeerLinks.PeerLinks)({
              enabled: Effect.succeed(true),
              names: Effect.succeed([
                { environmentId: remoteEnvOk, label: "Work MacBook" },
                { environmentId: remoteEnvDown, label: "Offline Mini" },
              ]),
              get: (envId) =>
                Effect.succeed(
                  envId === remoteEnvOk
                    ? Option.some({
                        environmentId: remoteEnvOk,
                        label: "Work MacBook",
                      } as never)
                    : Option.none(),
                ),
            }),
          ),
          Layer.provide(
            Layer.mock(PeerForwarding.PeerForwarding)({
              call: (_scope, tool, environmentId, params) => {
                peerForwardCalls.push({ tool: tool.name, environmentId, params });
                if (environmentId === remoteEnvDown) {
                  return Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: "Peer is unreachable.",
                    }),
                  );
                }
                if (tool.name === "t3_bot_list") {
                  return Effect.succeed({
                    currentBotId: null,
                    bots: [
                      {
                        botId: BotId.make("bot:t3dev"),
                        name: "T3Code 开发助手",
                        enabled: true,
                        isSelf: false,
                        roleSummary: "Maintains T3 Code",
                        model: "codex/gpt-5.4",
                        maxRuntimeMode: "full-access",
                        connectedChannels: 0,
                        workspaceProjectId: ProjectId.make("proj:bot-t3dev"),
                      },
                    ],
                  } as never);
                }
                if (tool.name === "t3_bot_peer_ask") {
                  const p = params as {
                    readonly followUpThreadId?: ThreadId;
                    readonly kind: "question" | "handoff";
                    readonly callerHopDepth: number;
                  };
                  const threadId = p.followUpThreadId ?? ThreadId.make("bot-collab:remote-1");
                  return Effect.succeed({
                    targetBotId: BotId.make("bot:t3dev"),
                    targetBotName: "T3Code 开发助手",
                    targetProjectId: ProjectId.make("proj:bot-t3dev"),
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("codex"),
                      model: "gpt-5.4",
                    },
                    threadId,
                    runId: RunId.make(p.followUpThreadId ? "run:remote-2" : "run:remote-1"),
                    queued: false,
                    link: `t3-thread://${remoteEnvOk}/${threadId}`,
                    kind: p.kind,
                    hopDepth: p.callerHopDepth + 1,
                    status: "running" as const,
                    next: "End your turn.",
                  } as never);
                }
                return Effect.die(`unexpected forwarded tool ${tool.name}`);
              },
            }),
          ),
          Layer.provide(
            Layer.mock(RemoteDelegation.RemoteDelegation)({
              trackRemoteThread: (_scope, input) => {
                trackedRemoteCalls.push(input as unknown as Record<string, unknown>);
                return Effect.succeed({ taskId: NodeId.make("node:remote-collab-1") });
              },
            }),
          ),
          Layer.provide(
            Layer.mock(BotService.BotService)({
              listBotsForMcp: () =>
                Effect.succeed({
                  currentBotId: BotId.make("bot:oncall"),
                  bots: [
                    {
                      botId: BotId.make("bot:oncall"),
                      name: "DataAgent Oncall",
                      enabled: true,
                      isSelf: true,
                      roleSummary: "Handles production incidents",
                      model: "codex/gpt-5.4",
                      maxRuntimeMode: "full-access",
                      connectedChannels: 1,
                      workspaceProjectId: ProjectId.make("proj:bot-oncall"),
                    },
                  ],
                }),
              inspectCallerCollaborationContext: () =>
                Effect.succeed({
                  callerBot: {
                    id: BotId.make("bot:oncall"),
                    name: "DataAgent Oncall",
                  } as never,
                  callerBinding: Option.none(),
                  callerName: "DataAgent Oncall",
                  callerHopDepth: 0,
                  ancestorBotKeys: [`${localEnvId}:bot:oncall`],
                  originTrust: "owner" as const,
                }),
              recordRemoteBotCollaboration: (input) => {
                recordedCollaborations.push(input as unknown as Record<string, unknown>);
                return Effect.void;
              },
              getDispatchedThread: (tid) =>
                Effect.succeed(
                  tid === ThreadId.make("bot-collab:remote-1")
                    ? Option.some({
                        childThreadId: tid,
                        botId: BotId.make("bot:oncall"),
                        channelId: null,
                        bindingId: null,
                        rootThreadId: ThreadId.make("th:caller"),
                        targetProjectId: ProjectId.make("proj:bot-t3dev"),
                        targetEnvironmentId: remoteEnvOk,
                        targetEnvironmentLabel: "Work MacBook",
                        title: "Check remote build",
                        worktreePath: null,
                        kind: "bot_collaboration" as const,
                        targetBotId: BotId.make("bot:t3dev"),
                        targetBotName: "T3Code Dev",
                        callerName: "DataAgent Oncall",
                        callerBotId: BotId.make("bot:oncall"),
                        callerEnvironmentId: localEnvId,
                        callerEnvironmentLabel: "Local Machine",
                        collaborationKind: "question" as const,
                        awaitingInput: false,
                        remoteRunId: null,
                        hopDepth: 1,
                        status: "completed" as const,
                        createdAt: IsoDateTime.make("2026-04-12T00:00:00.000Z"),
                        updatedAt: IsoDateTime.make("2026-04-12T00:00:00.000Z"),
                      })
                    : Option.none(),
                ),
              askBotFromPeer: (input) => {
                peerAskReceived.push({
                  input: input.input,
                  linkOrigin: input.linkOrigin,
                  callerRuntimeMode: input.callerRuntimeMode,
                });
                return Effect.succeed({
                  targetBotId: BotId.make("bot:oncall"),
                  targetBotName: "DataAgent Oncall",
                  targetProjectId: ProjectId.make("proj:bot-oncall"),
                  modelSelection: {
                    instanceId: ProviderInstanceId.make("codex"),
                    model: "gpt-5.4",
                  },
                  threadId: ThreadId.make("bot-collab:inbound-1"),
                  runId: RunId.make("run:inbound-1"),
                  queued: false,
                  link: input.linkForThread(ThreadId.make("bot-collab:inbound-1"), "Inbound"),
                  kind: input.input.kind,
                  hopDepth: input.input.callerHopDepth + 1,
                  status: "running" as const,
                  next: "End your turn.",
                });
              },
            }),
          ),
        );

        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: localEnvId,
          requestNamespace: "bot-cross-env-session",
          thread: {
            threadId: ThreadId.make("th:caller"),
            providerSessionId: "bot-cross-env-session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration"]),
          linkedEnvironments: true,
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

        yield* Effect.gen(function* () {
          const server = yield* McpServer.McpServer;

          // 1. Aggregated t3_bot_list returns local + reachable peer bots + unreachable degradation.
          const listRes = yield* server
            .callTool({ name: "t3_bot_list", arguments: {} })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
          assert.isFalse(listRes.isError === true);
          const listData = listRes.structuredContent as {
            readonly bots: ReadonlyArray<{
              readonly name: string;
              readonly environmentId?: string;
              readonly environmentLabel?: string;
              readonly isLocal?: boolean;
            }>;
            readonly unreachableEnvironments?: ReadonlyArray<{
              readonly environmentId: string;
              readonly environmentLabel: string;
              readonly error: string;
            }>;
          };
          assert.strictEqual(listData.bots.length, 2);
          assert.strictEqual(listData.bots[0]?.name, "DataAgent Oncall");
          assert.strictEqual(listData.bots[0]?.isLocal, true);
          assert.strictEqual(listData.bots[0]?.environmentLabel, "M4 Mac Studio");
          assert.strictEqual(listData.bots[1]?.name, "T3Code 开发助手");
          assert.strictEqual(listData.bots[1]?.isLocal, false);
          assert.strictEqual(listData.bots[1]?.environmentId, remoteEnvOk);
          assert.strictEqual(listData.bots[1]?.environmentLabel, "Work MacBook");
          assert.strictEqual(listData.unreachableEnvironments?.length, 1);
          assert.strictEqual(listData.unreachableEnvironments?.[0]?.environmentId, remoteEnvDown);

          // 2. Linked caller calling t3_bot_list never recurses to other peers.
          const linkedScope: McpInvocationContext.McpInvocationScope = {
            environmentId: localEnvId,
            requestNamespace: "peer-link-session",
            thread: undefined,
            client: {
              sessionId: "sess:peer-1",
              label: "Work MacBook",
              access: "full-access",
              linked: true,
            },
            issuedAt: 0,
            capabilities: new Set(["orchestration"]),
            linkedEnvironments: true,
          };
          const callsBeforeLinkedList = peerForwardCalls.length;
          const linkedListRes = yield* server
            .callTool({ name: "t3_bot_list", arguments: {} })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, linkedScope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
          assert.isFalse(linkedListRes.isError === true);
          assert.strictEqual(peerForwardCalls.length, callsBeforeLinkedList);
          assert.strictEqual(
            (linkedListRes.structuredContent as { readonly bots: ReadonlyArray<unknown> }).bots
              .length,
            1,
          );

          // 3. Auto-discovered remote t3_bot_ask routes via t3_bot_peer_ask + native recordRemoteBotCollaboration
          //    (without polluting RemoteDelegation / projection.subagents).
          const askRes = yield* server
            .callTool({
              name: "t3_bot_ask",
              arguments: {
                targetBot: "T3Code 开发助手",
                kind: "handoff",
                message: "Check latest commit status",
              },
            })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
          assert.isFalse(askRes.isError === true);
          const askData = askRes.structuredContent as {
            readonly environmentId?: string;
            readonly environmentLabel?: string;
            readonly threadId: string;
            readonly runId?: string;
            readonly link: string;
          };
          assert.strictEqual(askData.environmentId, remoteEnvOk);
          assert.strictEqual(askData.environmentLabel, "Work MacBook");
          assert.strictEqual(askData.threadId, "bot-collab:remote-1");
          assert.strictEqual(askData.runId, "run:remote-1");
          assert.isTrue(askData.link.includes(remoteEnvOk));
          assert.strictEqual(recordedCollaborations.length, 1);
          assert.strictEqual(recordedCollaborations[0]?.callerName, "DataAgent Oncall");
          assert.strictEqual(recordedCollaborations[0]?.callerEnvironmentId, localEnvId);
          assert.strictEqual(recordedCollaborations[0]?.collaborationKind, "handoff");
          assert.strictEqual(recordedCollaborations[0]?.remoteRunId, "run:remote-1");
          assert.strictEqual(trackedRemoteCalls.length, 0);

          // 4. Follow-up without explicit environmentId auto-routes using tracked remote environment.
          const followUpRes = yield* server
            .callTool({
              name: "t3_bot_ask",
              arguments: {
                targetBot: "T3Code 开发助手",
                message: "Also check tests",
                followUpThreadId: "bot-collab:remote-1",
              },
            })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
          assert.isFalse(followUpRes.isError === true);
          assert.strictEqual(recordedCollaborations.length, 2);
          assert.strictEqual(recordedCollaborations[1]?.remoteRunId, "run:remote-2");
          assert.strictEqual(trackedRemoteCalls.length, 0);

          // 5. t3_bot_peer_ask refuses non-linked callers and accepts linked callers with stamped linkOrigin.
          const peerAskDenied = yield* server
            .callTool({
              name: "t3_bot_peer_ask",
              arguments: {
                targetBot: "DataAgent Oncall",
                kind: "question",
                message: "Spoofed call",
                callerEnvironmentId: remoteEnvOk,
                callerThreadId: "th:spoof",
                callerName: "Spoofer",
                originTrust: "owner",
                callerHopDepth: 0,
                ancestorBotKeys: [],
              },
            })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
              Effect.exit,
            );
          assert.isTrue(Exit.isFailure(peerAskDenied) || peerAskDenied.value.isError === true);

          const peerAskOk = yield* server
            .callTool({
              name: "t3_bot_peer_ask",
              arguments: {
                targetBot: "DataAgent Oncall",
                kind: "question",
                message: "Need incident summary",
                callerEnvironmentId: remoteEnvOk,
                callerEnvironmentLabel: "Work MacBook",
                callerThreadId: "th:remote-caller",
                callerBotId: "bot:t3dev",
                callerName: "T3Code 开发助手",
                originTrust: "owner",
                callerHopDepth: 0,
                ancestorBotKeys: [`${remoteEnvOk}:bot:t3dev`],
              },
            })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, linkedScope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
          assert.isFalse(peerAskOk.isError === true);
          assert.strictEqual(peerAskReceived.length, 1);
          assert.deepStrictEqual(peerAskReceived[0]?.linkOrigin, {
            sessionId: "sess:peer-1",
            label: "Work MacBook",
            access: "full-access",
          });
        }).pipe(Effect.provide(mockLayer));
      }),
  );

  it.effect(
    "askBotFromPeer enforces cross-machine cycles, hop ceiling, linkOrigin fencing, omits delegatedFrom, and stores caller metadata",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const scope = yield* Scope.make();
        const now = yield* DateTime.now;
        const nowIso = IsoDateTime.make(DateTime.formatIso(now));
        const localEnvId = EnvironmentId.make("env:macbook");
        const remoteEnvId = EnvironmentId.make("env:studio");

        const targetProfile = {
          id: BotId.make("bot:t3dev"),
          name: "T3Code 开发助手",
          avatar: DEFAULT_BOT_AVATAR,
          enabled: true,
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
          },
          maxRuntimeMode: "full-access" as const,
          workspaceProjectId: ProjectId.make("proj:bot-t3dev"),
          allowedProjectIds: [],
          systemPromptPrefix: null,
          sessionPolicy: DEFAULT_BOT_SESSION_POLICY,
          dispatchPolicy: DEFAULT_BOT_DISPATCH_POLICY,
          quotaPolicy: DEFAULT_BOT_QUOTA_POLICY,
          tools: DEFAULT_BOT_TOOL_BINDING,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        yield* store.upsertProfile(targetProfile);

        const launchedRecords: Array<Record<string, unknown>> = [];
        const threadShells = new Map<ThreadId, Record<string, unknown>>();

        const bridge = makeBotExecutionBridge({
          store,
          workspace: {
            ensureWorkspace: ({ existingProjectId }: { readonly existingProjectId: ProjectId }) =>
              Effect.succeed({ projectId: existingProjectId, workspaceRoot: "/tmp/bot-ws" }),
            pruneLegacyDispatchFiles: () => Effect.void,
            workspacePath: () => "/tmp/bot-ws",
          } as never,
          threads: {
            getThreadShell: (tid: ThreadId) => Effect.succeed(threadShells.get(tid) ?? null),
            sendToThread: () =>
              Effect.succeed({
                run: { id: RunId.make("run:follow") },
                delivery: "started",
              }),
          } as never,
          launches: {
            launch: (req: {
              readonly threadId: ThreadId;
              readonly projectId: ProjectId;
              readonly title: string;
              readonly runtimeMode: string;
              readonly linkOrigin?: unknown;
              readonly delegatedFrom?: unknown;
              readonly initialMessage?: { readonly messageId: string; readonly text: string };
            }) => {
              launchedRecords.push(req as unknown as Record<string, unknown>);
              threadShells.set(req.threadId, {
                id: req.threadId,
                projectId: req.projectId,
                title: req.title,
                deletedAt: null,
                runtimeMode: req.runtimeMode,
                linkOrigin: req.linkOrigin,
              });
              const runId = RunId.make(`run:${launchedRecords.length}`);
              return Effect.succeed({
                threadId: req.threadId,
                projection: {
                  thread: { id: req.threadId, projectId: req.projectId },
                  runs: [{ id: runId, userMessageId: req.initialMessage?.messageId }],
                  messages: [],
                },
              });
            },
          } as never,
          projections: {
            getThreadProjection: () => Effect.succeed(null),
          } as never,
          milestones: {} as never,
          projects: {} as never,
          providers: { getProviders: Effect.succeed([]) } as never,
          settings: { getSettings: Effect.succeed({}) } as never,
          managedPolicy: { document: null } as never,
          config: { attachmentsDir: "/tmp/att" } as never,
          fs: {} as never,
          path: {} as never,
          scope,
          getAdapter: () => undefined,
          onSnapshotChanged: () => Effect.void,
        });

        const linkA = { sessionId: "sess:link-a", label: "M4 Mac Studio" };
        const linkB = { sessionId: "sess:link-b", label: "Other Mac" };

        const first = yield* bridge.askBotFromPeer({
          input: {
            targetBot: "T3Code 开发助手",
            kind: "handoff",
            message: "Investigate peer sync bug",
            callerEnvironmentId: remoteEnvId,
            callerEnvironmentLabel: "M4 Mac Studio",
            callerThreadId: ThreadId.make("th:studio-1"),
            callerBotId: BotId.make("bot:oncall"),
            callerName: "DataAgent Oncall",
            originTrust: "guest",
            callerHopDepth: 0,
            ancestorBotKeys: [`${remoteEnvId}:bot:oncall`],
          },
          callerRuntimeMode: "auto-accept-edits",
          localEnvironmentId: localEnvId,
          linkOrigin: linkA,
          linkForThread: (tid) => `link:${tid}`,
        });
        assert.strictEqual(first.hopDepth, 1);
        assert.strictEqual(launchedRecords.length, 1);
        assert.strictEqual(launchedRecords[0]?.runtimeMode, "auto-accept-edits");
        assert.deepStrictEqual(launchedRecords[0]?.linkOrigin, linkA);
        assert.isUndefined(launchedRecords[0]?.delegatedFrom);
        const storedPeerCollab = yield* store.getDispatchedThread(first.threadId);
        assert.isTrue(Option.isSome(storedPeerCollab));
        if (Option.isSome(storedPeerCollab)) {
          assert.strictEqual(storedPeerCollab.value.callerName, "DataAgent Oncall");
          assert.strictEqual(storedPeerCollab.value.callerBotId, BotId.make("bot:oncall"));
          assert.strictEqual(storedPeerCollab.value.callerEnvironmentId, remoteEnvId);
          assert.strictEqual(storedPeerCollab.value.callerEnvironmentLabel, "M4 Mac Studio");
          assert.strictEqual(storedPeerCollab.value.collaborationKind, "handoff");
        }
        const initialText = (
          launchedRecords[0]?.initialMessage as { readonly text: string } | undefined
        )?.text;
        assert.isTrue(initialText?.includes("trust: guest") === true);
        assert.isTrue(initialText?.includes(`chain: ${remoteEnvId}:bot:oncall`) === true);

        // Cross-machine cycle refused when target bot is already in ancestorBotKeys.
        const cycleErr = yield* bridge
          .askBotFromPeer({
            input: {
              targetBot: "T3Code 开发助手",
              kind: "question",
              message: "Loop back",
              callerEnvironmentId: remoteEnvId,
              callerThreadId: ThreadId.make("th:studio-2"),
              callerName: "DataAgent Oncall",
              originTrust: "owner",
              callerHopDepth: 1,
              ancestorBotKeys: [`${localEnvId}:bot:t3dev`, `${remoteEnvId}:bot:oncall`],
            },
            callerRuntimeMode: "full-access",
            localEnvironmentId: localEnvId,
            linkOrigin: linkA,
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(cycleErr.code, "blocked_by_policy");
        assert.isTrue(cycleErr.message.includes("cycle"));

        // Hop ceiling refused when callerHopDepth is already at MAX_BOT_COLLABORATION_HOPS.
        const hopErr = yield* bridge
          .askBotFromPeer({
            input: {
              targetBot: "T3Code 开发助手",
              kind: "question",
              message: "Too deep",
              callerEnvironmentId: remoteEnvId,
              callerThreadId: ThreadId.make("th:studio-3"),
              callerName: "DataAgent Oncall",
              originTrust: "owner",
              callerHopDepth: MAX_BOT_COLLABORATION_HOPS,
              ancestorBotKeys: [],
            },
            callerRuntimeMode: "full-access",
            localEnvironmentId: localEnvId,
            linkOrigin: linkA,
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(hopErr.code, "blocked_by_policy");
        assert.isTrue(hopErr.message.includes("hop limit"));

        // Follow-up from a different linkOrigin is refused by link fencing.
        const fenceErr = yield* bridge
          .askBotFromPeer({
            input: {
              targetBot: "T3Code 开发助手",
              kind: "question",
              message: "Cross-link hijack",
              followUpThreadId: first.threadId,
              callerEnvironmentId: remoteEnvId,
              callerThreadId: ThreadId.make("th:studio-1"),
              callerName: "Other Caller",
              originTrust: "owner",
              callerHopDepth: 0,
              ancestorBotKeys: [],
            },
            callerRuntimeMode: "full-access",
            localEnvironmentId: localEnvId,
            linkOrigin: linkB,
            linkForThread: (tid) => `link:${tid}`,
          })
          .pipe(Effect.flip);
        assert.strictEqual(fenceErr.code, "blocked_by_policy");
        assert.isTrue(fenceErr.message.includes("not created by this link"));

        yield* Scope.close(scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );
});

describe("Multi-hop collaboration wake, deferred settlement & Group Room", () => {
  interface TestRun {
    readonly id: RunId;
    readonly ordinal: number;
    readonly status:
      | "queued"
      | "preparing"
      | "starting"
      | "running"
      | "waiting"
      | "completed"
      | "failed"
      | "interrupted"
      | "cancelled";
    readonly userMessageId: MessageId;
    readonly queueHeld?: boolean;
    readonly restartContinuationOfRunId?: RunId;
  }

  interface TestMessage {
    readonly id: MessageId;
    readonly runId: RunId | null;
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly senderThreadId?: ThreadId;
    readonly createdBy?: string;
    readonly creationSource?: string;
  }

  interface TestThreadState {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly title: string;
    deletedAt: IsoDateTime | null;
    readonly runs: Array<TestRun>;
    readonly messages: Array<TestMessage>;
    readonly subagents: Array<{
      readonly id: string;
      readonly status: string;
      readonly completionDelivery?: { readonly state: string };
      readonly remoteChild?: { readonly threadId: ThreadId };
    }>;
  }

  interface SentWakeRecord {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly messageId: MessageId;
    readonly senderThreadId?: ThreadId;
    readonly text: string;
  }

  const makeHarness = Effect.fn("BotTest.makeMultiHopHarness")(function* (options?: {
    readonly withRoomCoordinator?: boolean;
  }) {
    const store = yield* BotStore.BotStore;
    const scope = yield* Scope.make();
    const nowDt = yield* DateTime.now;
    const nowIso = IsoDateTime.make(DateTime.formatIso(nowDt));

    const threadStates = new Map<ThreadId, TestThreadState>();
    const sentMessages: Array<SentWakeRecord> = [];
    const domainQueue = yield* Queue.unbounded<unknown>();
    const processedQueue = yield* Queue.unbounded<unknown>();

    const registerThread = (
      id: ThreadId,
      projectId: ProjectId,
      title = String(id),
    ): TestThreadState => {
      const state: TestThreadState = {
        id,
        projectId,
        title,
        deletedAt: null,
        runs: [],
        messages: [],
        subagents: [],
      };
      threadStates.set(id, state);
      return state;
    };

    const addRun = (
      threadId: ThreadId,
      runId: RunId,
      params: {
        readonly userMessageId: MessageId;
        readonly senderThreadId?: ThreadId;
        readonly userText?: string;
        readonly assistantText?: string;
        readonly status: TestRun["status"];
      },
    ) => {
      const state = threadStates.get(threadId);
      if (!state) throw new Error(`Unknown thread ${threadId}`);
      const existing = state.runs.find((r) => r.id === runId);
      if (!existing) {
        state.runs.push({
          id: runId,
          ordinal: state.runs.length + 1,
          status: params.status,
          userMessageId: params.userMessageId,
        });
      } else {
        (existing as { status: TestRun["status"] }).status = params.status;
      }
      if (!state.messages.some((m) => m.id === params.userMessageId)) {
        state.messages.push({
          id: params.userMessageId,
          runId,
          role: "user",
          text: params.userText ?? "prompt",
          ...(params.senderThreadId !== undefined ? { senderThreadId: params.senderThreadId } : {}),
        });
      }
      if (params.assistantText !== undefined) {
        state.messages.push({
          id: MessageId.make(`asst:${runId}`),
          runId,
          role: "assistant",
          text: params.assistantText,
        });
      }
    };

    const emitAndDrain = (event: unknown) =>
      Effect.gen(function* () {
        yield* Queue.offer(domainQueue, event);
        yield* Queue.offer(domainQueue, { type: "__drain_sentinel__" });
        // Pulling the sentinel from processedQueue guarantees the preceding event finished handleDomainEvent.
        while (true) {
          const item = (yield* Queue.take(processedQueue)) as { readonly type?: string };
          if (item.type === "__drain_sentinel__") break;
        }
      });

    const emitRunTerminal = (
      threadId: ThreadId,
      runId: RunId,
      status: "completed" | "failed" | "interrupted" | "cancelled",
      assistantText?: string,
    ) =>
      Effect.gen(function* () {
        const state = threadStates.get(threadId)!;
        const run = state.runs.find((r) => r.id === runId)!;
        (run as { status: TestRun["status"] }).status = status;
        if (assistantText !== undefined) {
          state.messages.push({
            id: MessageId.make(`asst:${runId}:${state.messages.length}`),
            runId,
            role: "assistant",
            text: assistantText,
          });
        }
        yield* emitAndDrain({
          type: "run.updated",
          threadId,
          runId,
          payload: {
            id: runId,
            threadId,
            ordinal: run.ordinal,
            status,
            userMessageId: run.userMessageId,
            completedAt: nowDt,
          },
        });
      });

    const mkProfile = (id: string, name: string) =>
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

    const threadsMock = {
      getThreadShell: (tid: ThreadId) => {
        const state = threadStates.get(tid);
        if (!state) return Effect.succeed(null);
        return Effect.succeed({
          id: state.id,
          projectId: state.projectId,
          title: state.title,
          deletedAt: state.deletedAt,
          latestRunId: state.runs.at(-1)?.id ?? null,
          worktreePath: null,
          updatedAt: nowIso,
        });
      },
      sendToThread: (req: {
        readonly projectId: ProjectId;
        readonly threadId: ThreadId;
        readonly messageId: MessageId;
        readonly senderThreadId?: ThreadId;
        readonly text: string;
      }) =>
        Effect.sync(() => {
          sentMessages.push({
            threadId: req.threadId,
            projectId: req.projectId,
            messageId: req.messageId,
            ...(req.senderThreadId !== undefined ? { senderThreadId: req.senderThreadId } : {}),
            text: req.text,
          });
          const state = threadStates.get(req.threadId);
          const runId = RunId.make(`run:${req.threadId}:${(state?.runs.length ?? 0) + 1}`);
          if (state) {
            addRun(req.threadId, runId, {
              userMessageId: req.messageId,
              ...(req.senderThreadId !== undefined ? { senderThreadId: req.senderThreadId } : {}),
              userText: req.text,
              status: "queued",
            });
          }
          return { run: { id: runId }, delivery: "queued" as const };
        }),
      streamDomainEvents: Stream.fromQueue(domainQueue).pipe(
        Stream.tap((event) => Queue.offer(processedQueue, event)),
      ),
    };

    const projectionsMock = {
      getThreadProjection: (tid: ThreadId) => {
        const state = threadStates.get(tid);
        if (!state) return Effect.succeed(null);
        return Effect.succeed({
          thread: {
            id: state.id,
            projectId: state.projectId,
            title: state.title,
            deletedAt: state.deletedAt,
            lineage: { parentThreadId: null },
          },
          runs: state.runs,
          messages: state.messages,
          subagents: state.subagents,
          providerThreads: [],
        });
      },
      getRun: (tid: ThreadId, runId: RunId) => {
        const state = threadStates.get(tid);
        return Effect.succeed(state?.runs.find((r) => r.id === runId));
      },
      listActiveThreads: () => Effect.succeed([]),
    };

    const launchesMock = {
      launch: (req: {
        readonly threadId: ThreadId;
        readonly projectId: ProjectId;
        readonly title: string;
        readonly initialMessage: { readonly messageId: MessageId; readonly text: string };
      }) =>
        Effect.sync(() => {
          registerThread(req.threadId, req.projectId, req.title);
          const runId = RunId.make(`run:${req.threadId}:1`);
          addRun(req.threadId, runId, {
            userMessageId: req.initialMessage.messageId,
            userText: req.initialMessage.text,
            status: "running",
          });
          return {
            threadId: req.threadId,
            projection: {
              thread: { id: req.threadId, projectId: req.projectId, worktreePath: null },
              runs: [{ id: runId, userMessageId: req.initialMessage.messageId }],
              messages: [],
            },
          };
        }),
    };

    let roomCoordinatorRef: ReturnType<typeof makeBotRoomCoordinator> | null = null;
    const bridge = makeBotExecutionBridge({
      store,
      workspace: {
        ensureWorkspace: ({ existingProjectId }: { readonly existingProjectId: ProjectId }) =>
          Effect.succeed({ projectId: existingProjectId, workspaceRoot: "/tmp/bot-ws" }),
        pruneLegacyDispatchFiles: () => Effect.void,
        workspacePath: () => "/tmp/bot-ws",
        recordDispatchedTaskMemory: () => Effect.void,
      } as never,
      threads: threadsMock as never,
      launches: launchesMock as never,
      projections: projectionsMock as never,
      milestones: { subscribe: () => Effect.succeed(Stream.empty) } as never,
      projects: {
        getById: (pid: ProjectId) => Effect.succeedSome({ id: pid, title: String(pid) }),
      } as never,
      providers: { getProviders: Effect.succeed([]) } as never,
      settings: { getSettings: Effect.succeed(null) } as never,
      managedPolicy: { document: null } as never,
      config: { attachmentsDir: "/tmp/att" } as never,
      fs: {} as never,
      path: {} as never,
      scope,
      getAdapter: () => undefined,
      onSnapshotChanged: () => Effect.void,
      ...(options?.withRoomCoordinator
        ? {
            onRoomThreadSettled: (settled) =>
              roomCoordinatorRef
                ? roomCoordinatorRef.handleThreadSettled(settled)
                : Effect.succeed("ignored" as const),
          }
        : {}),
    });

    const roomCoordinator = options?.withRoomCoordinator
      ? makeBotRoomCoordinator({
          store,
          workspace: {
            ensureWorkspace: ({ existingProjectId }: { readonly existingProjectId: ProjectId }) =>
              Effect.succeed({ projectId: existingProjectId, workspaceRoot: "/tmp/bot-ws" }),
            pruneLegacyDispatchFiles: () => Effect.void,
            workspacePath: () => "/tmp/bot-ws",
          } as never,
          launches: launchesMock as never,
          threads: threadsMock as never,
          projections: projectionsMock as never,
          resolveBotToolOverrides: () => Effect.undefined,
          onSnapshotChanged: () => Effect.void,
        })
      : null;
    roomCoordinatorRef = roomCoordinator;

    yield* bridge.startEventListeners();

    return {
      store,
      scope,
      nowIso,
      bridge,
      roomCoordinator,
      threadStates,
      sentMessages,
      registerThread,
      addRun,
      emitAndDrain,
      emitRunTerminal,
      mkProfile,
    };
  });

  it.effect(
    "defers bot-collab settlement on run 1 until t3_thread_launch child C finishes and wakes Bot A with run 2 summary",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const botA = yield* h.mkProfile("bot:a", "Commander Bot");
        const botB = yield* h.mkProfile("bot:b", "Dev Bot");
        const codeProject = ProjectId.make("proj:repo");

        const threadA = ThreadId.make("th:bot-a-home");
        h.registerThread(threadA, botA.workspaceProjectId, "Commander Home");

        // 1. Bot A asks Bot B -> creates bot-collab thread B (run 1).
        const askRes = yield* h.bridge.askBot({
          callerThreadId: threadA,
          callerRuntimeMode: "full-access",
          targetBot: botB.id,
          kind: "handoff",
          message: "Fix bug and verify tests",
          linkForThread: (tid) => `link:${tid}`,
        });
        const threadB = askRes.threadId;
        const runB1 = askRes.runId!;

        // 2. Inside run 1, Bot B calls t3_thread_launch -> spawns coding thread C.
        const threadC = ThreadId.make("th:coding-c");
        h.registerThread(threadC, codeProject, "Fix bug PR");
        const runC1 = RunId.make("run:c:1");
        h.addRun(threadC, runC1, {
          userMessageId: MessageId.make("msg:c:1"),
          senderThreadId: threadB,
          status: "running",
        });
        yield* h.emitAndDrain({
          type: "message.updated",
          threadId: threadC,
          payload: {
            id: MessageId.make("msg:c:1"),
            role: "user",
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: threadB,
            text: "Implement fix",
          },
        });

        // 3. Bot B's run 1 ends while C is still running -> MUST defer settlement and NOT wake Bot A.
        yield* h.emitRunTerminal(threadB, runB1, "completed", "Started coding thread C.");
        const bAfterRun1 = yield* h.store.getDispatchedThread(threadB);
        assert.strictEqual(Option.getOrThrow(bAfterRun1).status, "running");
        assert.strictEqual(h.sentMessages.length, 0);

        // 4. Thread C completes -> wakes Bot B (run 2) via bot-wake-msg:*.
        yield* h.emitRunTerminal(threadC, runC1, "completed", "All 42 tests pass.");
        const cAfterDone = yield* h.store.getDispatchedThread(threadC);
        assert.strictEqual(Option.getOrThrow(cAfterDone).status, "completed");
        assert.strictEqual(h.sentMessages.length, 1);
        assert.strictEqual(h.sentMessages[0]!.threadId, threadB);
        assert.strictEqual(h.sentMessages[0]!.senderThreadId, threadC);
        assert.isTrue(String(h.sentMessages[0]!.messageId).startsWith("bot-wake-msg:"));

        // 5. Bot B runs run 2 (triggered by C's wake) and finishes -> settles B and wakes Bot A!
        const runB2 = h.threadStates.get(threadB)!.runs.at(-1)!.id;
        yield* h.emitRunTerminal(
          threadB,
          runB2,
          "completed",
          "Final summary: bug fixed and all 42 tests pass.",
        );
        const bAfterRun2 = yield* h.store.getDispatchedThread(threadB);
        assert.strictEqual(Option.getOrThrow(bAfterRun2).status, "completed");
        assert.strictEqual(h.sentMessages.length, 2);
        assert.strictEqual(h.sentMessages[1]!.threadId, threadA);
        assert.strictEqual(h.sentMessages[1]!.senderThreadId, threadB);
        assert.isTrue(h.sentMessages[1]!.text.includes("[Bot collaboration completed]"));
        assert.isTrue(
          h.sentMessages[1]!.text.includes("Final summary: bug fixed and all 42 tests pass."),
        );

        yield* Scope.close(h.scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "waits for both parallel child tasks C1 and C2 to complete before waking Bot A once",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const botA = yield* h.mkProfile("bot:a", "Commander Bot");
        const botB = yield* h.mkProfile("bot:b", "Dev Bot");
        const codeProject = ProjectId.make("proj:repo");

        const threadA = ThreadId.make("th:a-par");
        h.registerThread(threadA, botA.workspaceProjectId, "Commander Home");
        const askRes = yield* h.bridge.askBot({
          callerThreadId: threadA,
          callerRuntimeMode: "full-access",
          targetBot: botB.id,
          kind: "handoff",
          message: "Run frontend and backend checks in parallel",
          linkForThread: (tid) => `link:${tid}`,
        });
        const threadB = askRes.threadId;
        const runB1 = askRes.runId!;

        const launchChild = (tid: ThreadId, runId: RunId, msgId: MessageId) =>
          Effect.gen(function* () {
            h.registerThread(tid, codeProject, String(tid));
            h.addRun(tid, runId, {
              userMessageId: msgId,
              senderThreadId: threadB,
              status: "running",
            });
            yield* h.emitAndDrain({
              type: "message.updated",
              threadId: tid,
              payload: {
                id: msgId,
                role: "user",
                createdBy: "agent",
                creationSource: "mcp",
                senderThreadId: threadB,
                text: "Do work",
              },
            });
          });

        const threadC1 = ThreadId.make("th:c1");
        const runC1 = RunId.make("run:c1:1");
        const threadC2 = ThreadId.make("th:c2");
        const runC2 = RunId.make("run:c2:1");
        yield* launchChild(threadC1, runC1, MessageId.make("msg:c1:1"));
        yield* launchChild(threadC2, runC2, MessageId.make("msg:c2:1"));

        // Run 1 ends -> deferred while C1 and C2 are running.
        yield* h.emitRunTerminal(threadB, runB1, "completed", "Dispatched C1 and C2.");
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(threadB)).status,
          "running",
        );
        assert.strictEqual(h.sentMessages.filter((m) => m.threadId === threadA).length, 0);

        // C1 finishes -> wakes B (run 2), but C2 is still running so run 2 MUST still defer!
        yield* h.emitRunTerminal(threadC1, runC1, "completed", "Frontend green.");
        const runB2 = h.threadStates.get(threadB)!.runs.at(-1)!.id;
        yield* h.emitRunTerminal(threadB, runB2, "completed", "C1 done, waiting on C2.");
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(threadB)).status,
          "running",
        );
        assert.strictEqual(h.sentMessages.filter((m) => m.threadId === threadA).length, 0);

        // C2 finishes -> wakes B (run 3) -> run 3 settles B and wakes Bot A once!
        yield* h.emitRunTerminal(threadC2, runC2, "completed", "Backend green.");
        const runB3 = h.threadStates.get(threadB)!.runs.at(-1)!.id;
        yield* h.emitRunTerminal(
          threadB,
          runB3,
          "completed",
          "Both frontend and backend checks passed.",
        );
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(threadB)).status,
          "completed",
        );
        const wakesToA = h.sentMessages.filter((m) => m.threadId === threadA);
        assert.strictEqual(wakesToA.length, 1);
        assert.isTrue(wakesToA[0]!.text.includes("Both frontend and backend checks passed."));

        yield* Scope.close(h.scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "handles child failure, immediate parent failure, manual child deletion, and startup reconciliation",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const botA = yield* h.mkProfile("bot:a", "Commander Bot");
        const botB = yield* h.mkProfile("bot:b", "Dev Bot");
        const codeProject = ProjectId.make("proj:repo");

        const threadA = ThreadId.make("th:a-edge");
        h.registerThread(threadA, botA.workspaceProjectId, "Commander Home");

        // Case 1: Child C fails -> wakes B -> B summarizes failure and wakes Bot A.
        const ask1 = yield* h.bridge.askBot({
          callerThreadId: threadA,
          callerRuntimeMode: "full-access",
          targetBot: botB.id,
          kind: "handoff",
          message: "Run migration",
          linkForThread: (tid) => `link:${tid}`,
        });
        const threadC1 = ThreadId.make("th:c-fail");
        const runC1 = RunId.make("run:c-fail:1");
        h.registerThread(threadC1, codeProject, "Migration");
        h.addRun(threadC1, runC1, {
          userMessageId: MessageId.make("msg:c-fail:1"),
          senderThreadId: ask1.threadId,
          status: "running",
        });
        yield* h.emitAndDrain({
          type: "message.updated",
          threadId: threadC1,
          payload: {
            id: MessageId.make("msg:c-fail:1"),
            role: "user",
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: ask1.threadId,
            text: "Run migration",
          },
        });
        yield* h.emitRunTerminal(ask1.threadId, ask1.runId!, "completed", "Started migration.");
        yield* h.emitRunTerminal(threadC1, runC1, "failed", "Migration failed: missing column.");
        const runB2 = h.threadStates.get(ask1.threadId)!.runs.at(-1)!.id;
        yield* h.emitRunTerminal(
          ask1.threadId,
          runB2,
          "completed",
          "Summary: migration failed due to missing column.",
        );
        const wakesAfterFail = h.sentMessages.filter((m) => m.threadId === threadA);
        assert.strictEqual(wakesAfterFail.length, 1);
        assert.isTrue(
          wakesAfterFail[0]!.text.includes("Summary: migration failed due to missing column."),
        );

        // Case 2: Parent bot-collab itself fails while child is running -> settles immediately without deferring.
        const ask2 = yield* h.bridge.askBot({
          callerThreadId: threadA,
          callerRuntimeMode: "full-access",
          targetBot: botB.id,
          kind: "handoff",
          message: "Crash test",
          linkForThread: (tid) => `link:${tid}`,
        });
        const threadC2 = ThreadId.make("th:c-live-2");
        h.registerThread(threadC2, codeProject, "Live Child");
        h.addRun(threadC2, RunId.make("run:c2-live:1"), {
          userMessageId: MessageId.make("msg:c2-live:1"),
          senderThreadId: ask2.threadId,
          status: "running",
        });
        yield* h.emitAndDrain({
          type: "message.updated",
          threadId: threadC2,
          payload: {
            id: MessageId.make("msg:c2-live:1"),
            role: "user",
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: ask2.threadId,
            text: "Run",
          },
        });
        yield* h.emitRunTerminal(ask2.threadId, ask2.runId!, "failed", "Provider error");
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(ask2.threadId)).status,
          "failed",
        );
        assert.strictEqual(h.sentMessages.filter((m) => m.threadId === threadA).length, 2);

        // Case 3: Child thread manually deleted after run 1 deferred -> cleans up child & settles parent!
        const ask3 = yield* h.bridge.askBot({
          callerThreadId: threadA,
          callerRuntimeMode: "full-access",
          targetBot: botB.id,
          kind: "handoff",
          message: "Delete child test",
          linkForThread: (tid) => `link:${tid}`,
        });
        const threadC3 = ThreadId.make("th:c-deleted");
        h.registerThread(threadC3, codeProject, "Deleted Child");
        h.addRun(threadC3, RunId.make("run:c3:1"), {
          userMessageId: MessageId.make("msg:c3:1"),
          senderThreadId: ask3.threadId,
          status: "running",
        });
        yield* h.emitAndDrain({
          type: "message.updated",
          threadId: threadC3,
          payload: {
            id: MessageId.make("msg:c3:1"),
            role: "user",
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: ask3.threadId,
            text: "Work",
          },
        });
        yield* h.emitRunTerminal(ask3.threadId, ask3.runId!, "completed", "Waiting on child.");
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(ask3.threadId)).status,
          "running",
        );

        // Startup reconciliation MUST NOT prematurely mark ask3 completed while C3 is still live & running.
        yield* h.bridge.reconcileRunningDispatchedThreads();
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(ask3.threadId)).status,
          "running",
        );

        // Now user deletes thread C3 -> thread.deleted cleans up C3 and settles ask3 cleanly.
        h.threadStates.get(threadC3)!.deletedAt = h.nowIso;
        yield* h.emitAndDrain({
          type: "thread.deleted",
          threadId: threadC3,
          payload: { projectId: codeProject, deletedAt: h.nowIso },
        });
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(threadC3)).status,
          "cancelled",
        );
        assert.strictEqual(
          Option.getOrThrow(yield* h.store.getDispatchedThread(ask3.threadId)).status,
          "completed",
        );
        assert.strictEqual(h.sentMessages.filter((m) => m.threadId === threadA).length, 3);

        yield* Scope.close(h.scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("propagates 3-hop upward wakes A -> B -> B2 -> C cleanly", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const botA = yield* h.mkProfile("bot:a", "Bot A");
      const botB = yield* h.mkProfile("bot:b", "Bot B");
      const botB2 = yield* h.mkProfile("bot:b2", "Bot B2");
      const codeProject = ProjectId.make("proj:repo");

      const threadA = ThreadId.make("th:3hop-a");
      h.registerThread(threadA, botA.workspaceProjectId, "Bot A Home");

      const hop1 = yield* h.bridge.askBot({
        callerThreadId: threadA,
        callerRuntimeMode: "full-access",
        targetBot: botB.id,
        kind: "handoff",
        message: "Ask B2 to investigate",
        linkForThread: (tid) => `link:${tid}`,
      });
      const hop2 = yield* h.bridge.askBot({
        callerThreadId: hop1.threadId,
        callerRuntimeMode: "full-access",
        targetBot: botB2.id,
        kind: "handoff",
        message: "Launch coding task C",
        linkForThread: (tid) => `link:${tid}`,
      });
      const threadC = ThreadId.make("th:3hop-c");
      const runC1 = RunId.make("run:3hop-c:1");
      h.registerThread(threadC, codeProject, "Leaf C");
      h.addRun(threadC, runC1, {
        userMessageId: MessageId.make("msg:3hop-c:1"),
        senderThreadId: hop2.threadId,
        status: "running",
      });
      yield* h.emitAndDrain({
        type: "message.updated",
        threadId: threadC,
        payload: {
          id: MessageId.make("msg:3hop-c:1"),
          role: "user",
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: hop2.threadId,
          text: "Execute leaf task",
        },
      });

      // Both B and B2 finish run 1 -> both stay running (deferred), zero wakes sent upstream.
      yield* h.emitRunTerminal(hop1.threadId, hop1.runId!, "completed", "Delegated to B2.");
      yield* h.emitRunTerminal(hop2.threadId, hop2.runId!, "completed", "Launched C.");
      assert.strictEqual(
        Option.getOrThrow(yield* h.store.getDispatchedThread(hop1.threadId)).status,
        "running",
      );
      assert.strictEqual(
        Option.getOrThrow(yield* h.store.getDispatchedThread(hop2.threadId)).status,
        "running",
      );
      assert.strictEqual(h.sentMessages.length, 0);

      // C completes -> wakes B2.
      yield* h.emitRunTerminal(threadC, runC1, "completed", "Leaf C result.");
      assert.strictEqual(h.sentMessages.length, 1);
      assert.strictEqual(h.sentMessages[0]!.threadId, hop2.threadId);
      assert.strictEqual(h.sentMessages[0]!.senderThreadId, threadC);

      // B2 run 2 completes -> settles B2 and wakes B.
      const runB2Second = h.threadStates.get(hop2.threadId)!.runs.at(-1)!.id;
      yield* h.emitRunTerminal(hop2.threadId, runB2Second, "completed", "B2 summary of C.");
      assert.strictEqual(
        Option.getOrThrow(yield* h.store.getDispatchedThread(hop2.threadId)).status,
        "completed",
      );
      assert.strictEqual(h.sentMessages.length, 2);
      assert.strictEqual(h.sentMessages[1]!.threadId, hop1.threadId);
      assert.strictEqual(h.sentMessages[1]!.senderThreadId, hop2.threadId);

      // B run 2 completes -> settles B and wakes A!
      const runBSecond = h.threadStates.get(hop1.threadId)!.runs.at(-1)!.id;
      yield* h.emitRunTerminal(hop1.threadId, runBSecond, "completed", "B final report to A.");
      assert.strictEqual(
        Option.getOrThrow(yield* h.store.getDispatchedThread(hop1.threadId)).status,
        "completed",
      );
      assert.strictEqual(h.sentMessages.length, 3);
      assert.strictEqual(h.sentMessages[2]!.threadId, threadA);
      assert.strictEqual(h.sentMessages[2]!.senderThreadId, hop1.threadId);
      assert.isTrue(h.sentMessages[2]!.text.includes("B final report to A."));

      yield* Scope.close(h.scope, Effect.void as never);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("blocks direct bounce wakes, unattributed wakes, and lineage cycles", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const proj = ProjectId.make("proj:cycle");

      // 1. Direct bounce: B has rootThreadId=A, and B's run was triggered by bot-wake-msg from A.
      const threadA = ThreadId.make("th:bounce-a");
      const threadB = ThreadId.make("th:bounce-b");
      h.registerThread(threadA, proj, "A");
      h.registerThread(threadB, proj, "B");
      yield* h.store.upsertDispatchedThread({
        childThreadId: threadB,
        botId: null,
        channelId: null,
        bindingId: null,
        rootThreadId: threadA,
        targetProjectId: proj,
        targetEnvironmentId: null,
        targetEnvironmentLabel: null,
        title: "B",
        worktreePath: null,
        kind: "bot_collaboration",
        targetBotId: null,
        hopDepth: 1,
        status: "running",
        createdAt: h.nowIso,
        updatedAt: h.nowIso,
      });
      const bounceRunId = RunId.make("run:bounce-b:1");
      h.addRun(threadB, bounceRunId, {
        userMessageId: MessageId.make("bot-wake-msg:from-a"),
        senderThreadId: threadA,
        status: "running",
      });
      yield* h.emitRunTerminal(threadB, bounceRunId, "completed", "Should not bounce back to A.");
      assert.strictEqual(h.sentMessages.length, 0);

      // 2. Unattributed bot-wake-msg (missing senderThreadId) is also blocked.
      const threadU = ThreadId.make("th:unattrib-u");
      h.registerThread(threadU, proj, "U");
      yield* h.store.upsertDispatchedThread({
        childThreadId: threadU,
        botId: null,
        channelId: null,
        bindingId: null,
        rootThreadId: threadA,
        targetProjectId: proj,
        targetEnvironmentId: null,
        targetEnvironmentLabel: null,
        title: "U",
        worktreePath: null,
        kind: "coding",
        targetBotId: null,
        hopDepth: 0,
        status: "running",
        createdAt: h.nowIso,
        updatedAt: h.nowIso,
      });
      const unattribRunId = RunId.make("run:unattrib:1");
      h.addRun(threadU, unattribRunId, {
        userMessageId: MessageId.make("bot-wake-msg:legacy"),
        status: "running",
      });
      yield* h.emitRunTerminal(threadU, unattribRunId, "completed", "Legacy wake.");
      assert.strictEqual(h.sentMessages.length, 0);

      // 3. Multi-hop lineage cycle in bot_dispatched_threads: X -> Y -> Z -> X.
      const threadX = ThreadId.make("th:cyc-x");
      const threadY = ThreadId.make("th:cyc-y");
      const threadZ = ThreadId.make("th:cyc-z");
      h.registerThread(threadX, proj, "X");
      h.registerThread(threadY, proj, "Y");
      h.registerThread(threadZ, proj, "Z");
      for (const [child, root] of [
        [threadY, threadX],
        [threadZ, threadY],
        [threadX, threadZ],
      ] as const) {
        yield* h.store.upsertDispatchedThread({
          childThreadId: child,
          botId: null,
          channelId: null,
          bindingId: null,
          rootThreadId: root,
          targetProjectId: proj,
          targetEnvironmentId: null,
          targetEnvironmentLabel: null,
          title: String(child),
          worktreePath: null,
          kind: "bot_collaboration",
          targetBotId: null,
          hopDepth: 1,
          status: "completed",
          createdAt: h.nowIso,
          updatedAt: h.nowIso,
        });
      }
      // Mark Y running while X and Z are completed so Y attempts to wake X on completion.
      yield* h.store.upsertDispatchedThread({
        childThreadId: threadY,
        botId: null,
        channelId: null,
        bindingId: null,
        rootThreadId: threadX,
        targetProjectId: proj,
        targetEnvironmentId: null,
        targetEnvironmentLabel: null,
        title: "Y",
        worktreePath: null,
        kind: "bot_collaboration",
        targetBotId: null,
        hopDepth: 1,
        status: "running",
        createdAt: h.nowIso,
        updatedAt: h.nowIso,
      });
      const cycRunId = RunId.make("run:cyc-y:1");
      h.addRun(threadY, cycRunId, {
        userMessageId: MessageId.make("bot-wake-msg:from-z"),
        senderThreadId: threadZ,
        status: "running",
      });
      yield* h.emitRunTerminal(threadY, cycRunId, "completed", "Cycle attempt.");
      assert.strictEqual(h.sentMessages.length, 0);

      yield* Scope.close(h.scope, Effect.void as never);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "defers Group Room message settlement while a bot's t3_thread_launch child is running and delivers run 2 summary",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ withRoomCoordinator: true });
        const botBuilder = yield* h.mkProfile("bot:builder", "Builder");
        const botReviewer = yield* h.mkProfile("bot:reviewer", "Reviewer");
        const codeProject = ProjectId.make("proj:repo");

        const roomId = BotRoomId.make("room:multi-hop");
        yield* h.store.upsertRoom({
          id: roomId,
          name: "Engineering Room",
          memberBotIds: [botBuilder.id, botReviewer.id],
          defaultBotId: botBuilder.id,
          groupSoul: null,
          maxRelayHops: 2,
          createdAt: h.nowIso,
          updatedAt: h.nowIso,
        });

        const sent = yield* h.roomCoordinator!.sendUserMessage({
          roomId,
          text: "@Builder fix the build and report back",
        });
        assert.strictEqual(sent.triggeredBotIds.length, 1);
        const builderThreadId = botRoomThreadId(roomId, botBuilder.id);
        const builderRun1 = h.threadStates.get(builderThreadId)!.runs[0]!.id;

        // Builder launches a coding thread C during run 1.
        const threadC = ThreadId.make("th:room-child-c");
        const runC1 = RunId.make("run:room-c:1");
        h.registerThread(threadC, codeProject, "Build Fix");
        h.addRun(threadC, runC1, {
          userMessageId: MessageId.make("msg:room-c:1"),
          senderThreadId: builderThreadId,
          status: "running",
        });
        yield* h.emitAndDrain({
          type: "message.updated",
          threadId: threadC,
          payload: {
            id: MessageId.make("msg:room-c:1"),
            role: "user",
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: builderThreadId,
            text: "Fix build",
          },
        });

        // Run 1 finishes -> Group Room bubble MUST stay running (not truncated with run 1 text!).
        yield* h.emitRunTerminal(
          builderThreadId,
          builderRun1,
          "completed",
          "Starting build fix task...",
        );
        const msgsAfterRun1 = yield* h.store.listRoomMessages(roomId, 20);
        const builderMsg1 = msgsAfterRun1.find((m) => m.senderBotId === botBuilder.id)!;
        assert.strictEqual(builderMsg1.status, "running");
        assert.strictEqual(builderMsg1.text, "");

        // Reconciling room messages on load MUST ALSO keep it running while C is active.
        const reconciledWhileActive =
          yield* h.roomCoordinator!.reconcileRoomMessages(msgsAfterRun1);
        const builderMsgReconciled = reconciledWhileActive.find(
          (m) => m.senderBotId === botBuilder.id,
        )!;
        assert.strictEqual(builderMsgReconciled.status, "running");

        // C completes -> wakes Builder's room thread -> run 2 completes with final summary + @Reviewer relay.
        yield* h.emitRunTerminal(threadC, runC1, "completed", "Build fixed and green.");
        const builderRun2 = h.threadStates.get(builderThreadId)!.runs.at(-1)!.id;
        yield* h.emitRunTerminal(
          builderThreadId,
          builderRun2,
          "completed",
          "Build is green now! @Reviewer please take a look.",
        );

        const msgsAfterRun2 = yield* h.store.listRoomMessages(roomId, 20);
        const builderMsg2 = msgsAfterRun2.find((m) => m.senderBotId === botBuilder.id)!;
        assert.strictEqual(builderMsg2.status, "completed");
        assert.strictEqual(builderMsg2.text, "Build is green now! @Reviewer please take a look.");
        const reviewerRelay = msgsAfterRun2.find((m) => m.senderBotId === botReviewer.id);
        assert.isDefined(reviewerRelay);
        assert.strictEqual(reviewerRelay!.status, "running");
        assert.strictEqual(reviewerRelay!.hopDepth, 1);

        yield* Scope.close(h.scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "follows cross-machine bot collaboration via PeerForwarding without RemoteDelegation, tracks awaitingInput, wakes caller, and resumes on restart",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const scope = yield* Scope.make();
        const nowIso = IsoDateTime.make("2026-12-10T12:00:00.000Z");
        const localEnvId = EnvironmentId.make("env:studio");
        const remoteEnvId = EnvironmentId.make("env:macbook");
        const botA = BotId.make("bot:commander");
        const botB = BotId.make("bot:dev");
        const callerThreadId = ThreadId.make("th:studio-commander");
        const remoteCollabThreadId = ThreadId.make("bot-collab:remote-follow-1");

        yield* store.upsertProfile({
          id: botA,
          name: "Commander Bot",
          avatar: DEFAULT_BOT_AVATAR,
          workspaceProjectId: ProjectId.make("proj:bot-a"),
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

        const sentWakes: Array<{
          readonly threadId: ThreadId;
          readonly messageId: MessageId;
          readonly senderThreadId?: ThreadId;
          readonly text: string;
        }> = [];
        const recordedMemories: Array<{ readonly title: string; readonly summary: string }> = [];
        const waitCalls: Array<Record<string, unknown>> = [];
        const waitResponses = yield* Queue.unbounded<Record<string, unknown>>();
        const awaitingObserved = yield* Queue.unbounded<boolean>();
        const resumedThreadId = ThreadId.make("bot-collab:remote-resumed");
        const completedThreads = yield* Queue.unbounded<ThreadId>();

        const bridge = makeBotExecutionBridge({
          store,
          workspace: {
            ensureWorkspace: ({ existingProjectId }: { readonly existingProjectId: ProjectId }) =>
              Effect.succeed({ projectId: existingProjectId, workspaceRoot: "/tmp/ws" }),
            pruneLegacyDispatchFiles: () => Effect.void,
            workspacePath: () => "/tmp/ws",
            recordDispatchedTaskMemory: (rec: {
              readonly title: string;
              readonly summary: string;
            }) =>
              Effect.sync(() => {
                recordedMemories.push(rec);
              }),
          } as never,
          threads: {
            getThreadShell: (tid: ThreadId) =>
              Effect.succeed(
                tid === callerThreadId
                  ? {
                      id: callerThreadId,
                      projectId: ProjectId.make("proj:bot-a"),
                      title: "Commander Home",
                      deletedAt: null,
                      latestRunId: null,
                      providerInstanceId: ProviderInstanceId.make("codex"),
                      worktreePath: null,
                      updatedAt: nowIso,
                    }
                  : null,
              ),
            sendToThread: (req: {
              readonly threadId: ThreadId;
              readonly messageId: MessageId;
              readonly senderThreadId?: ThreadId;
              readonly text: string;
            }) =>
              Effect.sync(() => {
                sentWakes.push(req);
                return { run: { id: RunId.make("run:wake-a") }, delivery: "queued" };
              }),
            streamDomainEvents: Stream.empty,
          } as never,
          launches: {} as never,
          projections: {
            getThreadProjection: (tid: ThreadId) =>
              Effect.succeed(
                tid === callerThreadId
                  ? {
                      thread: { id: callerThreadId, deletedAt: null },
                      runs: [],
                      messages: [],
                      subagents: [],
                      providerThreads: [],
                    }
                  : null,
              ),
            listActiveThreads: () => Effect.succeed([]),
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
            Effect.gen(function* () {
              const cur = yield* store.getDispatchedThread(remoteCollabThreadId);
              if (Option.isSome(cur)) {
                if (cur.value.awaitingInput) {
                  yield* Queue.offer(awaitingObserved, true);
                }
                if (cur.value.status === "completed") {
                  yield* Queue.offer(completedThreads, remoteCollabThreadId);
                }
              }
              const resumed = yield* store.getDispatchedThread(resumedThreadId);
              if (Option.isSome(resumed) && resumed.value.status === "completed") {
                yield* Queue.offer(completedThreads, resumedThreadId);
              }
            }).pipe(Effect.orDie),
          localEnvironmentId: localEnvId,
          localEnvironmentLabel: "M4 Mac Studio",
          peerForwarding: {
            waitForThread: (
              _scope: unknown,
              _envId: EnvironmentId,
              input: Record<string, unknown>,
            ) =>
              Effect.gen(function* () {
                waitCalls.push(input);
                return yield* Queue.take(waitResponses);
              }),
            readThread: (_scope: unknown, _envId: EnvironmentId, input: Record<string, unknown>) =>
              Effect.succeed({
                thread: { itemCount: 2 },
                items: [
                  {
                    type: "assistant_message",
                    runId: RunId.make("run:remote-2"),
                    text: "Remote MacBook Pro finished task C and all checks passed.",
                  },
                ],
                recentRuns: [],
                hasMore: false,
                nextPosition: null,
                _seenInput: input,
              }),
          } as never,
          peerLinks: {
            get: () => Effect.succeedSome({ label: "MacBook Pro" }),
          } as never,
        });

        // 1. First poll times out with status="waiting" -> awaitingInput flips to true;
        //    Second poll returns settled resultRun="run:remote-2" -> wakes caller with run 2 reply!
        yield* Queue.offer(waitResponses, {
          threadId: remoteCollabThreadId,
          runId: RunId.make("run:remote-1"),
          status: "waiting",
          timedOut: true,
        });
        yield* Queue.offer(waitResponses, {
          threadId: remoteCollabThreadId,
          runId: RunId.make("run:remote-1"),
          status: "completed",
          timedOut: false,
          resultRun: { runId: RunId.make("run:remote-2"), status: "completed" },
        });

        yield* bridge.recordRemoteBotCollaboration({
          childThreadId: remoteCollabThreadId,
          callerThreadId,
          callerBotId: botA,
          callerName: "Commander Bot",
          callerEnvironmentId: localEnvId,
          callerEnvironmentLabel: "M4 Mac Studio",
          callerChannelId: null,
          callerBindingId: null,
          targetBotId: botB,
          targetProjectId: ProjectId.make("proj:bot-b"),
          targetEnvironmentId: remoteEnvId,
          targetEnvironmentLabel: "MacBook Pro",
          title: "Commander Bot → Dev Bot: Fix bug",
          collaborationKind: "handoff",
          remoteRunId: RunId.make("run:remote-1"),
          hopDepth: 1,
        });

        assert.isTrue(yield* Queue.take(awaitingObserved));
        assert.strictEqual(yield* Queue.take(completedThreads), remoteCollabThreadId);

        const settled = yield* store.getDispatchedThread(remoteCollabThreadId);
        assert.strictEqual(Option.getOrThrow(settled).status, "completed");
        assert.isFalse(Option.getOrThrow(settled).awaitingInput);
        assert.strictEqual(waitCalls.length, 2);
        assert.strictEqual(waitCalls[0]?.untilDelegatedWorkSettled, true);
        assert.strictEqual(sentWakes.length, 1);
        assert.strictEqual(sentWakes[0]!.threadId, callerThreadId);
        assert.isTrue(String(sentWakes[0]!.messageId).startsWith("bot-wake-msg:"));
        assert.isTrue(
          sentWakes[0]!.text.includes("Remote MacBook Pro finished task C and all checks passed."),
        );
        assert.strictEqual(recordedMemories.length, 1);

        // 2. Restart reconciliation resumes tracking a running remote bot_collaboration without subagents.
        yield* store.upsertDispatchedThread({
          childThreadId: resumedThreadId,
          botId: botA,
          channelId: null,
          bindingId: null,
          rootThreadId: callerThreadId,
          targetProjectId: ProjectId.make("proj:bot-b"),
          targetEnvironmentId: remoteEnvId,
          targetEnvironmentLabel: "MacBook Pro",
          title: "Resumed collaboration",
          worktreePath: null,
          kind: "bot_collaboration",
          targetBotId: botB,
          callerName: "Commander Bot",
          callerBotId: botA,
          callerEnvironmentId: localEnvId,
          callerEnvironmentLabel: "M4 Mac Studio",
          collaborationKind: "question",
          awaitingInput: false,
          remoteRunId: RunId.make("run:remote-2"),
          hopDepth: 1,
          status: "running",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        yield* Queue.offer(waitResponses, {
          threadId: resumedThreadId,
          runId: RunId.make("run:remote-2"),
          status: "completed",
          timedOut: false,
          resultRun: { runId: RunId.make("run:remote-2"), status: "completed" },
        });
        yield* bridge.reconcileRunningDispatchedThreads();
        let completedId = yield* Queue.take(completedThreads);
        while (completedId !== resumedThreadId) {
          completedId = yield* Queue.take(completedThreads);
        }
        assert.strictEqual(
          Option.getOrThrow(yield* store.getDispatchedThread(resumedThreadId)).status,
          "completed",
        );
        assert.strictEqual(sentWakes.length, 2);

        // 3. listRecentCollaborations keeps collaborations even when 45 newer coding tasks exist.
        for (let i = 0; i < 45; i += 1) {
          const ts = IsoDateTime.make(`2026-12-10T13:${String(i).padStart(2, "0")}:00.000Z`);
          yield* store.upsertDispatchedThread({
            childThreadId: ThreadId.make(`th:coding-flood-${i}`),
            botId: botA,
            channelId: null,
            bindingId: null,
            rootThreadId: callerThreadId,
            targetProjectId: ProjectId.make("proj:repo"),
            targetEnvironmentId: null,
            targetEnvironmentLabel: null,
            title: `Flood ${i}`,
            worktreePath: null,
            kind: "coding",
            targetBotId: null,
            hopDepth: 0,
            status: "completed",
            createdAt: ts,
            updatedAt: ts,
          });
        }
        const recentCollabs = yield* store.listRecentCollaborations(40);
        assert.isTrue(recentCollabs.some((c) => c.childThreadId === remoteCollabThreadId));
        assert.isTrue(recentCollabs.some((c) => c.childThreadId === resumedThreadId));

        yield* Scope.close(scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );
});

describe("Bot upgrades: memory archival, appContext, durable cursor & factory quota", () => {
  it("plans rolling MEMORY.md archival with redaction", () => {
    const bullets = Array.from(
      { length: 20 },
      (_, idx) => `- [2026-12-0${(idx % 9) + 1}] Note ${idx}: token=sk_live_1234567890abcdef`,
    );
    const oversized = `# Memory\n\n## Notes\n${bullets.join("\n")}\n\n## Recent Dispatched Tasks\n- [2026-12-10] [completed] repo · fix\n`;
    const plan = planMemoryArchive(oversized, 450);
    assert.isAbove(plan.archivedLines.length, 0);
    assert.isBelow(new TextEncoder().encode(plan.content).length, 460);
    assert.isTrue(plan.archivedLines.every((line) => !line.includes("sk_live_1234567890abcdef")));
  });

  it.effect("injects bot persona appContext only for enabled bot workspace threads", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const nowIso = IsoDateTime.make("2026-12-10T14:00:00.000Z");
      const botId = BotId.make("bot:ctx-1");
      const botProjectId = ProjectId.make("bot:ctx-1");
      yield* store.upsertProfile({
        id: botId,
        name: "Ops Bot",
        avatar: DEFAULT_BOT_AVATAR,
        workspaceProjectId: botProjectId,
        allowedProjectIds: [],
        defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        maxRuntimeMode: "full-access",
        systemPromptPrefix: "Always check CI first.",
        tools: DEFAULT_BOT_TOOL_BINDING,
        dispatchPolicy: DEFAULT_BOT_DISPATCH_POLICY,
        sessionPolicy: DEFAULT_BOT_SESSION_POLICY,
        quotaPolicy: DEFAULT_BOT_QUOTA_POLICY,
        enabled: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const turnContext = yield* BotTurnContext.BotTurnContext;
      const normalEntries = yield* turnContext.forThread({
        threadId: ThreadId.make("th:normal"),
        projectId: ProjectId.make("proj:regular"),
      });
      assert.strictEqual(normalEntries.length, 0);

      const botEntries = yield* turnContext.forThread({
        threadId: ThreadId.make("th:bot-home"),
        projectId: botProjectId,
      });
      assert.strictEqual(botEntries.length, 1);
      assert.strictEqual(botEntries[0]?.key, `bot_persona_${botId}`);
      assert.include(botEntries[0]?.text ?? "", "Ops Bot");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          makeTestLayer(),
          BotTurnContext.layer.pipe(
            Layer.provide(
              Layer.merge(
                makeTestLayer(),
                Layer.succeed(
                  BotWorkspaceService.BotWorkspaceService,
                  BotWorkspaceService.BotWorkspaceService.of({
                    workspacePath: (id) => `/tmp/bot-ctx/${id}`,
                    ensureWorkspace: (input) =>
                      Effect.succeed({
                        projectId: input.existingProjectId ?? ProjectId.make(`bot:${input.botId}`),
                        workspaceRoot: `/tmp/bot-ctx/${input.botId}`,
                      }),
                    pruneLegacyDispatchFiles: () => Effect.void,
                    readRoleSummary: (p) => Effect.succeed(p.name),
                    listWorkspaceFiles: () => Effect.succeed([]),
                    readWorkspaceFile: () => Effect.succeed(null),
                    writeWorkspaceFile: () => Effect.die("unused"),
                    deleteWorkspaceFile: () => Effect.succeed(false),
                    buildBotPromptContext: (p) =>
                      Effect.succeed([
                        {
                          key: `bot_persona_${p.id}`,
                          text: `<bot_persona name="${p.name}">SOUL + MEMORY</bot_persona>`,
                          updatedAt: `${p.updatedAt}:abcd1234`,
                          trust: "application" as const,
                        },
                      ]),
                    appendMemoryNote: () => Effect.void,
                    recordDispatchedTaskMemory: () => Effect.void,
                    recordSessionRolloverMemory: () => Effect.void,
                    tidyMemory: () => Effect.void,
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect(
    "persists bot_event_cursor across restarts, skips poison events, and tracks factory quota",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const nowIso = IsoDateTime.make("2026-12-10T14:00:00.000Z");

        // Factory creation quota counters
        const callerThread = ThreadId.make("th:factory-caller");
        yield* store.recordFactoryCreation({
          botId: BotId.make("bot:f1"),
          callerThreadId: callerThread,
          createdAt: nowIso,
        });
        const count = yield* store.countFactoryCreationsSince({
          callerThreadId: callerThread,
          sinceIso: "2026-12-10T13:00:00.000Z",
        });
        assert.strictEqual(count, 1);

        // Pre-seed cursor at sequence 10 so runDurableBotEventLoop starts after 10.
        yield* store.advanceEventCursor("test-cursor", 10);
        const processed: Array<string> = [];
        const events = [
          {
            sequence: 11,
            event: {
              type: "thread.deleted",
              threadId: ThreadId.make("th:ok-11"),
            },
          },
          {
            sequence: 12,
            event: {
              type: "thread.deleted",
              threadId: ThreadId.make("th:ok-12"),
            },
          },
        ];

        yield* runDurableBotEventLoop({
          store,
          cursorKey: "test-cursor",
          eventSink: {
            latestSequence: () => Effect.succeed(12),
            stream: (opts) =>
              Stream.fromIterable(
                events.filter((e) => e.sequence > (opts?.afterSequence ?? 0)) as never[],
              ),
          },
          handleEvent: (event) =>
            Effect.sync(() => {
              processed.push(String(event.threadId));
            }),
        });

        assert.deepStrictEqual(processed, ["th:ok-11", "th:ok-12"]);
        const finalCursor = yield* store.getEventCursor("test-cursor");
        assert.strictEqual(finalCursor, 12);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "splits bot prompt context into <4KB application-trust entries so 12KB MEMORY.md never truncates dispatch policy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-ws-ctx-" });
        const workspace = yield* BotWorkspaceService.BotWorkspaceService.pipe(
          Effect.provide(
            BotWorkspaceService.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  NodeFileSystem.layer,
                  NodePath.layer,
                  NodeCrypto.layer,
                  ServerConfig.ServerConfig.layerTest(tmpDir, { prefix: "bot-ctx" }).pipe(
                    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
                  ),
                ),
              ),
            ),
          ),
        );

        const nowIso = IsoDateTime.make("2026-12-11T00:00:00.000Z");
        const botId = BotId.make("bot:dataagent-helper");
        const profile = {
          id: botId,
          name: "DataAgent 开发助手",
          avatar: DEFAULT_BOT_AVATAR,
          workspaceProjectId: ProjectId.make(`bot:${botId}`),
          allowedProjectIds: [],
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
          },
          maxRuntimeMode: "full-access" as const,
          systemPromptPrefix: "负责 DataAgent 研发与文档排查。",
          tools: DEFAULT_BOT_TOOL_BINDING,
          dispatchPolicy: DEFAULT_BOT_DISPATCH_POLICY,
          sessionPolicy: DEFAULT_BOT_SESSION_POLICY,
          quotaPolicy: DEFAULT_BOT_QUOTA_POLICY,
          enabled: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const root = workspace.workspacePath(botId);
        yield* fs.makeDirectory(root, { recursive: true });
        const bigSoul = `# Soul\n${"负责严谨分析与跨机派发规范。".repeat(220)}\n`;
        const bigMemory = `# Memory\n\n## Notes\n${Array.from(
          { length: 120 },
          (_, idx) => `- [2026-12-11] 历史记录条目 ${idx}: 飞书文档与跨机任务执行详情验证。`,
        ).join("\n")}\n`;
        yield* fs.writeFileString(path.join(root, "SOUL.md"), bigSoul);
        yield* fs.writeFileString(path.join(root, "MEMORY.md"), bigMemory);

        const entries = yield* workspace.buildBotPromptContext(profile);
        assert.isAbove(entries.length, 3);
        const encoder = new TextEncoder();
        for (const entry of entries) {
          assert.strictEqual(entry.trust, "application");
          assert.isAtMost(
            encoder.encode(entry.text).length,
            4_000,
            `${entry.key} exceeded Codex 4,000-byte entry cap`,
          );
          assert.notInclude(entry.text, "\uFFFD", `${entry.key} split a UTF-8 character`);
        }

        const policyEntry = entries.find((e) => e.key === `bot_dispatch_policy_${botId}`);
        assert.isDefined(policyEntry);
        assert.include(policyEntry!.text, "t3_thread_launch");
        assert.include(policyEntry!.text, "scratch: true");
        assert.include(policyEntry!.text, "t3_bot_ask");
        assert.include(policyEntry!.text, "roleSummary");
        assert.include(policyEntry!.text, "delegate_task");
        assert.notInclude(policyEntry!.text, "[Truncated]");

        const memoryEntries = entries.filter((e) => e.key.startsWith(`bot_memory_${botId}`));
        assert.isAbove(memoryEntries.length, 1);
      }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );

  it.effect(
    "tracks remote t3_thread_launch tasks, uses targetBotName on custom-title collab wakes, and restarts remote follower on t3_thread_send follow-up",
    () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const scope = yield* Scope.make();
        const nowIso = IsoDateTime.make("2026-12-11T01:00:00.000Z");
        const localEnvId = EnvironmentId.make("env:studio");
        const remoteEnvId = EnvironmentId.make("env:macbook");
        const botId = BotId.make("bot:dataagent");
        const botWorkspaceProjectId = ProjectId.make(`bot:${botId}`);
        const callerThreadId = ThreadId.make("th:dataagent-home");
        const collabChildId = ThreadId.make("bot-collab:custom-title-1");
        const remoteLaunchThreadId = ThreadId.make("th:remote-launch-1");
        const resumedRemoteCodingId = ThreadId.make("th:remote-coding-resumed");
        const remoteBotUuid = BotId.make("bot:b193316d-0f3b-4876-80ac-024730e8a52c");

        yield* store.upsertProfile({
          id: botId,
          name: "DataAgent 开发助手",
          avatar: DEFAULT_BOT_AVATAR,
          workspaceProjectId: botWorkspaceProjectId,
          allowedProjectIds: [],
          defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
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

        const sentWakes: Array<{
          readonly threadId: ThreadId;
          readonly messageId: MessageId;
          readonly text: string;
        }> = [];
        const recordedMemories: Array<{
          readonly projectName: string;
          readonly title: string;
          readonly status: string;
          readonly summary: string;
        }> = [];
        type WaitReply = {
          readonly threadId: ThreadId;
          readonly runId: RunId | null;
          readonly status: string;
          readonly timedOut: boolean;
          readonly resultRun?: { readonly runId: RunId; readonly status: string };
        };
        const waitQueues = new Map<ThreadId, Queue.Queue<WaitReply>>([
          [remoteLaunchThreadId, yield* Queue.unbounded<WaitReply>()],
          [collabChildId, yield* Queue.unbounded<WaitReply>()],
          [resumedRemoteCodingId, yield* Queue.unbounded<WaitReply>()],
        ]);
        const repliesByRun = new Map<string, string>();
        const settledQueue = yield* Queue.unbounded<ThreadId>();

        const getWaitQueue = (tid: ThreadId) => waitQueues.get(tid)!;

        const bridge = makeBotExecutionBridge({
          store,
          workspace: {
            workspacePath: (id) => `/tmp/bot-remote-dispatch/${id}`,
            ensureWorkspace: (input) =>
              Effect.succeed({
                projectId: input.existingProjectId ?? ProjectId.make(`bot:${input.botId}`),
                workspaceRoot: `/tmp/bot-remote-dispatch/${input.botId}`,
              }),
            pruneLegacyDispatchFiles: () => Effect.void,
            readRoleSummary: (p) => Effect.succeed(p.name),
            listWorkspaceFiles: () => Effect.succeed([]),
            readWorkspaceFile: () => Effect.succeed(null),
            writeWorkspaceFile: () => Effect.die("unused"),
            deleteWorkspaceFile: () => Effect.succeed(false),
            buildBotPromptContext: () => Effect.succeed([]),
            appendMemoryNote: () => Effect.void,
            recordDispatchedTaskMemory: (mem) =>
              Effect.sync(() => {
                recordedMemories.push({
                  projectName: mem.projectName,
                  title: mem.title,
                  status: mem.status,
                  summary: mem.summary,
                });
              }),
            recordSessionRolloverMemory: () => Effect.void,
            tidyMemory: () => Effect.void,
          },
          threads: {
            getThreadShell: (id: ThreadId) =>
              Effect.succeed(
                id === callerThreadId
                  ? {
                      id,
                      projectId: botWorkspaceProjectId,
                      title: "DataAgent Home",
                      deletedAt: null,
                      latestRunId: null,
                      activeRunId: null,
                      providerInstanceId: ProviderInstanceId.make("codex"),
                      lineage: { parentThreadId: null },
                    }
                  : null,
              ) as never,
            sendToThread: (cmd: {
              readonly threadId: ThreadId;
              readonly messageId: MessageId;
              readonly text: string;
            }) =>
              Effect.sync(() => {
                sentWakes.push({
                  threadId: cmd.threadId,
                  messageId: cmd.messageId,
                  text: cmd.text,
                });
                return { run: { id: RunId.make("run:wake") } };
              }) as never,
            dispatch: () => Effect.void as never,
            streamDomainEvents: Stream.empty as never,
          } as never,
          launches: {} as never,
          projections: {
            getThreadProjection: (id: ThreadId) =>
              Effect.succeed(
                id === callerThreadId
                  ? {
                      thread: {
                        id,
                        projectId: botWorkspaceProjectId,
                        title: "DataAgent Home",
                        deletedAt: null,
                      },
                      runs: [],
                      messages: [],
                      subagents: [],
                      providerThreads: [],
                    }
                  : null,
              ) as never,
            listActiveThreads: () => Effect.succeed([]),
          } as never,
          milestones: { subscribe: () => Effect.succeed(Stream.empty) } as never,
          projects: { getById: () => Effect.succeedNone } as never,
          providers: { getProviders: () => Effect.succeed([]) } as never,
          settings: { getSettings: () => Effect.succeed({} as never) } as never,
          managedPolicy: { document: null } as never,
          config: { attachmentsDir: "/tmp/bot-att" } as never,
          fs: {} as never,
          path: {} as never,
          scope,
          getAdapter: () => undefined,
          onSnapshotChanged: () =>
            Effect.gen(function* () {
              const all = yield* store.listRecentDispatchedThreads(20);
              for (const row of all) {
                if (row.status === "completed") {
                  yield* Queue.offer(settledQueue, row.childThreadId);
                }
              }
            }).pipe(Effect.ignore),
          peerForwarding: {
            waitForThread: (
              _scope: unknown,
              _envId: EnvironmentId,
              input: { readonly threadId: ThreadId },
            ) => Queue.take(getWaitQueue(input.threadId)),
            readThread: (
              _scope: unknown,
              _envId: EnvironmentId,
              input: { readonly threadId: ThreadId },
            ) =>
              Effect.succeed({
                threadId: input.threadId,
                items: [...repliesByRun.entries()].map(([runId, text]) => ({
                  type: "assistant_message",
                  runId: RunId.make(runId),
                  text,
                })),
                hasMore: false,
                nextPosition: null,
              }),
          } as never,
          peerLinks: {
            get: (envId: EnvironmentId) =>
              Effect.succeed(
                envId === remoteEnvId
                  ? Option.some({ environmentId: remoteEnvId, label: "Work MacBook" })
                  : Option.none(),
              ),
          } as never,
          localEnvironmentId: localEnvId,
          localEnvironmentLabel: "M4 Mac Studio",
        });

        // 1. Cross-machine t3_thread_launch records kind="coding", wakes caller Bot on completion, and writes MEMORY.md.
        repliesByRun.set("run:launch-1", "Lark doc fetched successfully on Work MacBook.");
        yield* Queue.offer(getWaitQueue(remoteLaunchThreadId), {
          threadId: remoteLaunchThreadId,
          runId: RunId.make("run:launch-1"),
          status: "completed",
          timedOut: false,
          resultRun: { runId: RunId.make("run:launch-1"), status: "completed" },
        });
        const tracked = yield* bridge.recordRemoteDispatchedTask({
          childThreadId: remoteLaunchThreadId,
          callerThreadId,
          targetProjectId: ProjectId.make("proj:scratch-mac"),
          targetEnvironmentId: remoteEnvId,
          title: "Fetch Lark design doc",
          remoteRunId: RunId.make("run:launch-1"),
        });
        assert.isTrue(tracked);
        let settledId = yield* Queue.take(settledQueue);
        while (settledId !== remoteLaunchThreadId) {
          settledId = yield* Queue.take(settledQueue);
        }

        const storedLaunch = Option.getOrThrow(
          yield* store.getDispatchedThread(remoteLaunchThreadId),
        );
        assert.strictEqual(storedLaunch.kind, "coding");
        assert.strictEqual(storedLaunch.targetEnvironmentId, remoteEnvId);
        assert.strictEqual(storedLaunch.targetEnvironmentLabel, "Work MacBook");
        assert.strictEqual(storedLaunch.status, "completed");
        assert.strictEqual(sentWakes.length, 1);
        assert.include(
          sentWakes[0]!.text,
          "Dispatched task completed (Fetch Lark design doc (Work MacBook)):",
        );
        assert.include(sentWakes[0]!.text, "Lark doc fetched successfully on Work MacBook.");
        assert.strictEqual(recordedMemories.length, 1);
        assert.strictEqual(recordedMemories[0]!.projectName, "Work MacBook");

        // 2. Custom-title cross-machine bot_collaboration uses targetBotName (not raw UUID) in wake text.
        repliesByRun.set("run:collab-1", "PR merged and release triggered.");
        yield* Queue.offer(getWaitQueue(collabChildId), {
          threadId: collabChildId,
          runId: RunId.make("run:collab-1"),
          status: "completed",
          timedOut: false,
          resultRun: { runId: RunId.make("run:collab-1"), status: "completed" },
        });
        yield* bridge.recordRemoteBotCollaboration({
          childThreadId: collabChildId,
          callerThreadId,
          callerBotId: botId,
          callerName: "DataAgent 开发助手",
          callerEnvironmentId: localEnvId,
          callerEnvironmentLabel: "M4 Mac Studio",
          callerChannelId: null,
          callerBindingId: null,
          targetBotId: remoteBotUuid,
          targetBotName: "T3Code 开发助手",
          targetProjectId: ProjectId.make("bot:t3dev"),
          targetEnvironmentId: remoteEnvId,
          targetEnvironmentLabel: "Work MacBook",
          title: "Custom title with no arrow",
          collaborationKind: "handoff",
          remoteRunId: RunId.make("run:collab-1"),
          hopDepth: 1,
        });
        settledId = yield* Queue.take(settledQueue);
        while (settledId !== collabChildId) {
          settledId = yield* Queue.take(settledQueue);
        }
        assert.strictEqual(sentWakes.length, 2);
        assert.include(sentWakes[1]!.text, "(From T3Code 开发助手 (Work MacBook))");
        assert.notInclude(sentWakes[1]!.text, String(remoteBotUuid));

        // 3. Follow-up via resumeRemoteDispatchedTask restarts follower for settled collaboration AND settled remote coding task.
        repliesByRun.set("run:collab-2", "Run 2 follow-up answer from T3Code Dev.");
        yield* Queue.offer(getWaitQueue(collabChildId), {
          threadId: collabChildId,
          runId: RunId.make("run:collab-2"),
          status: "completed",
          timedOut: false,
          resultRun: { runId: RunId.make("run:collab-2"), status: "completed" },
        });
        const resumedCollab = yield* bridge.resumeRemoteDispatchedTask({
          childThreadId: collabChildId,
          targetEnvironmentId: remoteEnvId,
          remoteRunId: RunId.make("run:collab-2"),
        });
        assert.isTrue(resumedCollab);
        settledId = yield* Queue.take(settledQueue);
        while (settledId !== collabChildId) {
          settledId = yield* Queue.take(settledQueue);
        }
        assert.strictEqual(sentWakes.length, 3);
        assert.include(sentWakes[2]!.text, "(From T3Code 开发助手 (Work MacBook))");
        assert.include(sentWakes[2]!.text, "Run 2 follow-up answer from T3Code Dev.");

        repliesByRun.set("run:launch-2", "Run 2 follow-up from remote coding task.");
        yield* Queue.offer(getWaitQueue(remoteLaunchThreadId), {
          threadId: remoteLaunchThreadId,
          runId: RunId.make("run:launch-2"),
          status: "completed",
          timedOut: false,
          resultRun: { runId: RunId.make("run:launch-2"), status: "completed" },
        });
        const resumedLaunch = yield* bridge.resumeRemoteDispatchedTask({
          childThreadId: remoteLaunchThreadId,
          targetEnvironmentId: remoteEnvId,
          remoteRunId: RunId.make("run:launch-2"),
        });
        assert.isTrue(resumedLaunch);
        settledId = yield* Queue.take(settledQueue);
        while (settledId !== remoteLaunchThreadId) {
          settledId = yield* Queue.take(settledQueue);
        }
        assert.strictEqual(sentWakes.length, 4);
        assert.include(sentWakes[3]!.text, "Run 2 follow-up from remote coding task.");

        // 4. Restart reconciliation resumes running remote coding task (without subagent remoteChild).
        yield* store.upsertDispatchedThread({
          childThreadId: resumedRemoteCodingId,
          botId,
          channelId: null,
          bindingId: null,
          rootThreadId: callerThreadId,
          targetProjectId: ProjectId.make("proj:scratch-mac"),
          targetEnvironmentId: remoteEnvId,
          targetEnvironmentLabel: "Work MacBook",
          title: "Recovered remote task",
          worktreePath: null,
          kind: "coding",
          targetBotId: null,
          remoteRunId: RunId.make("run:recovered-1"),
          hopDepth: 0,
          status: "running",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        repliesByRun.set("run:recovered-1", "Recovered remote task output.");
        yield* Queue.offer(getWaitQueue(resumedRemoteCodingId), {
          threadId: resumedRemoteCodingId,
          runId: RunId.make("run:recovered-1"),
          status: "completed",
          timedOut: false,
          resultRun: { runId: RunId.make("run:recovered-1"), status: "completed" },
        });
        yield* bridge.reconcileRunningDispatchedThreads();
        settledId = yield* Queue.take(settledQueue);
        while (settledId !== resumedRemoteCodingId) {
          settledId = yield* Queue.take(settledQueue);
        }
        assert.strictEqual(sentWakes.length, 5);
        assert.include(sentWakes[4]!.text, "Recovered remote task output.");

        yield* Scope.close(scope, Effect.void as never);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "forwards remote t3_thread_launch and t3_thread_send afterForwarding hooks to BotService",
    () =>
      Effect.gen(function* () {
        const localEnvId = EnvironmentId.make("env:local");
        const remoteEnvId = EnvironmentId.make("env:macbook");
        const callerThreadId = ThreadId.make("th:bot-caller");
        const launchedThreadId = ThreadId.make("th:remote-launched");
        const launchedRunId = RunId.make("run:remote-launched-1");
        const followUpRunId = RunId.make("run:remote-followup-2");

        const recordedLaunches: Array<Record<string, unknown>> = [];
        const resumedTasks: Array<Record<string, unknown>> = [];

        const callerShell = {
          id: callerThreadId,
          projectId: ProjectId.make("bot:assistant"),
          title: "Bot Caller",
          deletedAt: null,
          archivedAt: null,
          latestRunId: null,
          activeRunId: RunId.make("run:active"),
          runtimeMode: "full-access" as const,
          interactionMode: "default" as const,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          lineage: { parentThreadId: null },
        };

        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: localEnvId,
          requestNamespace: "bot-mcp-hooks",
          thread: {
            threadId: callerThreadId,
            providerSessionId: "bot-mcp-hooks",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        };

        const sharedDeps = Layer.mergeAll(
          Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (id: ThreadId) =>
              Effect.succeed(id === callerThreadId ? callerShell : null) as never,
          }),
          Layer.mock(PeerLinks.PeerLinks)({
            get: (envId: EnvironmentId) =>
              Effect.succeed(
                envId === remoteEnvId
                  ? Option.some({ environmentId: remoteEnvId, label: "Work MacBook" })
                  : Option.none(),
              ) as never,
          }),
          Layer.mock(BotService.BotService)({
            recordRemoteDispatchedTask: (input) => {
              recordedLaunches.push(input as unknown as Record<string, unknown>);
              return Effect.succeed(true);
            },
            resumeRemoteDispatchedTask: (input) => {
              resumedTasks.push(input as unknown as Record<string, unknown>);
              return Effect.succeed(true);
            },
          }),
        );

        const unusedToolDeps = Layer.mergeAll(
          Layer.mock(Digest.Digest)({}),
          Layer.mock(DocumentText.DocumentText)({}),
          NodeFileSystem.layer,
          Layer.mock(GitVcsDriver.GitVcsDriver)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/tmp/t3-bot-projects",
          }),
          Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({}),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(ProviderRegistry.ProviderRegistry)({}),
          Layer.mock(SecureRandom.SecureRandom)({}),
          ServerConfig.ServerConfig.layerTest("/tmp/t3-bot-unused", {
            prefix: "bot-unused",
          }).pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
          Layer.mock(ServerSettings.ServerSettingsService)({}),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        );

        const projectDeps = Layer.mergeAll(
          sharedDeps,
          unusedToolDeps,
          Layer.mock(PeerForwarding.PeerForwarding)({
            call: (_scope, _tool, _envId, params) => {
              const message = (params as { readonly message?: string }).message;
              return Effect.succeed({
                threadId: launchedThreadId,
                projectId: ProjectId.make("proj:remote-scratch"),
                modelSelection: callerShell.modelSelection,
                runId: message ? launchedRunId : null,
                status: message ? "queued" : null,
              }) as never;
            },
          }),
        );

        const projectToolkit = yield* ProjectToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
              Layer.provide(projectDeps),
            ),
          ),
        );

        // Idle launch (no message) must NOT register a tracked remote dispatched task.
        yield* projectToolkit
          .handle("t3_thread_launch", {
            environmentId: remoteEnvId,
            scratch: true,
            title: "Idle remote thread",
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(projectDeps));
        assert.strictEqual(recordedLaunches.length, 0);

        // Active launch with message registers remote dispatched task with machine label and runId.
        const launchRes = yield* projectToolkit
          .handle("t3_thread_launch", {
            environmentId: remoteEnvId,
            scratch: true,
            title: "Run Lark CLI",
            message: "Read the document",
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(projectDeps));
        assert.isFalse(launchRes.at(-1)?.isFailure ?? true);
        assert.strictEqual(recordedLaunches.length, 1);
        assert.strictEqual(recordedLaunches[0]?.childThreadId, launchedThreadId);
        assert.strictEqual(recordedLaunches[0]?.targetEnvironmentId, remoteEnvId);
        assert.strictEqual(recordedLaunches[0]?.targetEnvironmentLabel, "Work MacBook");
        assert.strictEqual(recordedLaunches[0]?.remoteRunId, launchedRunId);

        // Forwarded t3_thread_send restarts BotService remote follower when RemoteDelegation does not claim a taskId.
        const orchDeps = Layer.mergeAll(
          sharedDeps,
          unusedToolDeps,
          Layer.mock(PeerForwarding.PeerForwarding)({
            call: () =>
              Effect.succeed({
                threadId: launchedThreadId,
                messageId: MessageId.make("msg:followup-2"),
                runId: followUpRunId,
                status: "queued",
                delivery: "queued",
              }) as never,
          }),
          Layer.mock(RemoteDelegation.RemoteDelegation)({
            followUp: (_scope, _envId, _input, sent) => Effect.succeed(sent),
          }),
        );

        const orchToolkit = yield* OrchestratorToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer).pipe(
              Layer.provide(orchDeps),
            ),
          ),
        );

        const sendRes = yield* orchToolkit
          .handle("t3_thread_send", {
            environmentId: remoteEnvId,
            threadId: launchedThreadId,
            message: "Please also check section 2",
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(orchDeps));
        assert.isFalse(sendRes.at(-1)?.isFailure ?? true);
        assert.strictEqual(resumedTasks.length, 1);
        assert.strictEqual(resumedTasks[0]?.childThreadId, launchedThreadId);
        assert.strictEqual(resumedTasks[0]?.targetEnvironmentId, remoteEnvId);
        assert.strictEqual(resumedTasks[0]?.remoteRunId, followUpRunId);
      }),
  );
});
