import {
  BotCollaborationKind,
  BotMcpAskResult,
  BotMcpListResult,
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

const BotListTool = Tool.make("t3_bot_list", {
  description: "List persistent bots and their roles. Use before `t3_bot_ask`.",
  parameters: Schema.Struct({
    includeDisabled: Schema.optional(Schema.Boolean),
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

const BotAskTool = Tool.make("t3_bot_ask", {
  description:
    "Ask or hand off work to another persistent bot (by `botId` or name). Async: end your turn without polling; its reply wakes you automatically. Pass `followUpThreadId` to continue an existing collaboration thread.",
  parameters: Schema.Struct({
    targetBot: TrimmedNonEmptyString,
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

export const BotToolkit = Toolkit.make(BotListTool, BotAskTool);
