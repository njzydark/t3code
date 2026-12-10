import type { ProjectId, ThreadId } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as BotStore from "./BotStore.ts";
import * as BotWorkspaceService from "./BotWorkspaceService.ts";

export type BotTurnAppContext = NonNullable<
  ProviderAdapter.ProviderAdapterV2TurnInput["appContext"]
>;

export class BotTurnContext extends Context.Service<
  BotTurnContext,
  {
    readonly forThread: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<BotTurnAppContext>;
  }
>()("t3/bot/BotTurnContext") {}

function isBotWorkspaceProjectId(projectId: ProjectId): boolean {
  const raw = String(projectId);
  return raw.startsWith("bot:") || raw.startsWith("project:bot:");
}

export const forThread = (
  service: Option.Option<BotTurnContext["Service"]>,
  input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
  },
): Effect.Effect<BotTurnAppContext> =>
  Option.match(service, {
    onNone: () => Effect.succeed([]),
    onSome: (ctx) => ctx.forThread(input),
  });

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const workspace = yield* BotWorkspaceService.BotWorkspaceService;

  const resolveForThread: BotTurnContext["Service"]["forThread"] = Effect.fn(
    "BotTurnContext.forThread",
  )(function* (input) {
    // Fast path: non-bot threads incur zero DB or filesystem overhead.
    if (!isBotWorkspaceProjectId(input.projectId)) {
      return [];
    }
    const profiles = yield* store.listProfiles().pipe(Effect.orElseSucceed(() => [] as const));
    const profile = profiles.find(
      (entry) => entry.enabled && entry.workspaceProjectId === input.projectId,
    );
    if (!profile) {
      return [];
    }
    const payload = yield* workspace.buildBotPromptContext(profile).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Failed to build bot persona appContext", {
          botId: profile.id,
          threadId: input.threadId,
          error,
        }).pipe(Effect.as(null)),
      ),
    );
    return payload === null ? [] : [payload];
  });

  return BotTurnContext.of({
    forThread: resolveForThread,
  });
});

export const layer = Layer.effect(BotTurnContext, make);
