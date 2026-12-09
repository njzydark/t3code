import { type BotError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotService from "../../../bot/BotService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import { BotToolkit } from "./tools.ts";

const mapBotError = (error: BotError): OrchestratorMcpFailure => {
  switch (error.code) {
    case "blocked_by_policy":
      return new OrchestratorMcpFailure({
        code: "capability_denied",
        message: error.message,
      });
    case "not_found":
    case "validation":
    case "conflict":
      return new OrchestratorMcpFailure({
        code: "invalid_request",
        message: error.message,
      });
    default:
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: error.message,
      });
  }
};

const handlers = {
  t3_bot_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const bots = yield* BotService.BotService;
      return yield* bots
        .listBotsForMcp({
          callerThreadId: scope.thread?.threadId,
          includeDisabled: input.includeDisabled,
        })
        .pipe(Effect.mapError(mapBotError));
    }),
  ),
  t3_bot_ask: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* readCaller();
      if (scope.thread === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "t3_bot_ask must be called from an active thread.",
        });
      }
      const bots = yield* BotService.BotService;
      return yield* bots
        .askBot({
          callerThreadId: scope.thread.threadId,
          callerRuntimeMode: caller.limits.runtimeMode,
          targetBot: input.targetBot,
          kind: input.kind ?? "question",
          message: input.message,
          title: input.title,
          followUpThreadId: input.followUpThreadId,
          linkForThread: (threadId, title) =>
            McpInvocationContext.threadLinkFor(scope, threadId, title),
        })
        .pipe(Effect.mapError(mapBotError));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BotToolkit.tools>;

export const layer = McpToolAccess.toLayer(BotToolkit, handlers);
