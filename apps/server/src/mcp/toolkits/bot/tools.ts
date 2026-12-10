import {
  BotCollaborationKind,
  BotId,
  BotMcpAskResult,
  BotMcpCreateResult,
  BotMcpListResult,
  BotMcpPeerAskInput,
  BotMcpPeerAskResult,
  BotMcpUpdateResult,
  BotSha256Hex,
  BotWorkspaceFile,
  EnvironmentId,
  ModelSelection,
  OrchestratorMcpFailure,
  RuntimeMode,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotService from "../../../bot/BotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  BotService.BotService,
];

export const BotListTool = Tool.make("t3_bot_list", {
  description:
    "List persistent bots (local and linked environments, with environmentId). Use before `t3_bot_ask`.",
  parameters: Schema.Struct({
    includeDisabled: Schema.optional(Schema.Boolean),
    environmentId: Schema.optional(EnvironmentId),
  }),
  success: BotMcpListResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List persistent bots")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const BotAskTool = Tool.make("t3_bot_ask", {
  description:
    "Ask or hand off to another persistent bot (local or linked environment, by `botId` or name; pass `environmentId` when remote or ambiguous). Async: end your turn without polling; reply wakes you. Pass `followUpThreadId` to continue.",
  parameters: Schema.Struct({
    targetBot: TrimmedNonEmptyString,
    environmentId: Schema.optional(EnvironmentId),
    kind: Schema.optional(BotCollaborationKind),
    message: TrimmedNonEmptyString,
    title: Schema.optional(TrimmedNonEmptyString),
    followUpThreadId: Schema.optional(ThreadId),
  }),
  success: BotMcpAskResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Ask or hand off to another bot")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BotPeerAskTool = Tool.make("t3_bot_peer_ask", {
  description:
    "Internal peer-link collaboration bridge invoked by another linked T3 Code environment.",
  parameters: BotMcpPeerAskInput,
  success: BotMcpPeerAskResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Receive cross-machine bot collaboration")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

export const BotMemoryReadTool = Tool.make("t3_bot_memory_read", {
  description:
    "Read a persistent bot workspace file (SOUL.md, IDENTITY.md, MEMORY.md, PREFERENCES.md, or topics/<slug>.md). Omit `botId` to read the current bot's workspace.",
  parameters: Schema.Struct({
    botId: Schema.optional(BotId),
    relativePath: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({
    file: Schema.NullOr(BotWorkspaceFile),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read bot memory file")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BotMemoryWriteTool = Tool.make("t3_bot_memory_write", {
  description:
    "Write MEMORY.md, PREFERENCES.md, or topics/<slug>.md for a bot. Pass `expectedSha256` from `t3_bot_memory_read` for optimistic concurrency. Omit `botId` to update the current bot.",
  parameters: Schema.Struct({
    botId: Schema.optional(BotId),
    relativePath: TrimmedNonEmptyString,
    content: Schema.String,
    expectedSha256: Schema.optional(Schema.NullOr(BotSha256Hex)),
  }),
  success: Schema.Struct({
    file: BotWorkspaceFile,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Write bot memory file")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BotCreateTool = Tool.make("t3_bot_create", {
  description:
    "Create a new persistent T3 Bot after explicit user approval. Cannot exceed the calling thread's runtime mode or run inside scheduled tasks / guest messages.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
    rolePrompt: TrimmedNonEmptyString.check(Schema.isMaxLength(24_000)),
    modelSelection: Schema.optional(ModelSelection),
    maxRuntimeMode: Schema.optional(RuntimeMode),
  }),
  success: BotMcpCreateResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Create persistent bot")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BotUpdateTool = Tool.make("t3_bot_update", {
  description:
    "Update a bot's name, role instructions (`systemPromptPrefix`), or enabled state from an interactive user turn. Cannot escalate permissions or run in scheduled tasks.",
  parameters: Schema.Struct({
    botId: Schema.optional(BotId),
    name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    systemPromptPrefix: Schema.optional(
      Schema.NullOr(Schema.String.check(Schema.isMaxLength(24_000))),
    ),
    enabled: Schema.optional(Schema.Boolean),
  }),
  success: BotMcpUpdateResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Update persistent bot")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BotToolkit = Toolkit.make(
  BotListTool,
  BotAskTool,
  BotPeerAskTool,
  BotMemoryReadTool,
  BotMemoryWriteTool,
  BotCreateTool,
  BotUpdateTool,
);
