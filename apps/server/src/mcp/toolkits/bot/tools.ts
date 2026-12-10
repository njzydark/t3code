import {
  BotCollaborationKind,
  BotMcpAskResult,
  BotMcpListResult,
  BotMcpPeerAskInput,
  BotMcpPeerAskResult,
  EnvironmentId,
  OrchestratorMcpFailure,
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

export const BotToolkit = Toolkit.make(BotListTool, BotAskTool, BotPeerAskTool);
