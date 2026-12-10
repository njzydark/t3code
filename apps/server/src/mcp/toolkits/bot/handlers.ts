import {
  type BotError,
  type BotMcpAskResult,
  type BotMcpListResult,
  type BotMcpRemoteEnvironmentError,
  type BotMcpSummary,
  type EnvironmentId,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { formatThreadLink, hostedThreadLink } from "@t3tools/shared/threadLinks";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { MAX_BOT_COLLABORATION_HOPS } from "../../../bot/BotExecutionBridge.ts";
import * as BotService from "../../../bot/BotService.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import { assertNotLinked, fencingLinkOrigin } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import { BotListTool, BotPeerAskTool, BotToolkit } from "./tools.ts";

const PEER_BOT_LIST_TIMEOUT = Duration.seconds(6);
const PEER_BOT_LIST_CONCURRENCY = 4;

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

const remoteThreadLink = (
  scope: Pick<McpInvocationContext.McpInvocationScope, "client">,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title?: string,
): string => {
  const hostedAppUrl = scope.client?.hostedAppUrl;
  const ref = { environmentId, threadId };
  return hostedAppUrl === undefined
    ? formatThreadLink(ref, title)
    : hostedThreadLink(ref, hostedAppUrl);
};

const isUnknownPeerAskTool = (error: OrchestratorMcpFailure): boolean =>
  /t3_bot_peer_ask/i.test(error.message) &&
  /(unknown tool|not found|does not exist|unsupported)/i.test(error.message);

const enrichLocalBot = (
  bot: BotMcpSummary,
  environmentId: EnvironmentId,
  environmentLabel: string | undefined,
): BotMcpSummary => ({
  ...bot,
  environmentId,
  ...(environmentLabel !== undefined ? { environmentLabel } : {}),
  isLocal: true,
});

const enrichRemoteBot = (
  bot: BotMcpSummary,
  environmentId: EnvironmentId,
  environmentLabel: string,
): BotMcpSummary => ({
  ...bot,
  isSelf: false,
  environmentId,
  environmentLabel,
  isLocal: false,
});

const buildHandlers = Effect.gen(function* () {
  const forwardingOpt = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const linksOpt = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  const remoteDelegationOpt = yield* Effect.serviceOption(RemoteDelegation.RemoteDelegation);
  const serverEnvOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);

  const readLocalEnvironmentLabel = Effect.fnUntraced(function* () {
    if (Option.isNone(serverEnvOpt)) return undefined;
    return yield* serverEnvOpt.value.getDescriptor.pipe(
      Effect.map((descriptor) => descriptor.label),
      Effect.orElseSucceed(() => undefined),
    );
  });

  const canQueryLinkedPeers = Effect.fnUntraced(function* (
    scope: McpInvocationContext.McpInvocationScope,
    threads: ThreadManagementService.ThreadManagementService["Service"],
  ) {
    if (scope.linkedEnvironments === false) return false;
    if (scope.client?.linked === true) return false;
    if (!scope.capabilities.has("orchestration")) return false;
    if (Option.isNone(forwardingOpt) || Option.isNone(linksOpt)) return false;
    const enabled = yield* linksOpt.value.enabled.pipe(Effect.orElseSucceed(() => false));
    if (!enabled) return false;
    const callerShell =
      scope.thread === undefined
        ? null
        : yield* threads
            .getThreadShell(scope.thread.threadId)
            .pipe(Effect.orElseSucceed(() => null));
    return fencingLinkOrigin({ scope, caller: callerShell ?? undefined }) === undefined;
  });

  const listRemoteBotsFromPeer = Effect.fnUntraced(function* (
    scope: McpInvocationContext.McpInvocationScope,
    forwarding: PeerForwarding.PeerForwarding["Service"],
    peer: { readonly environmentId: EnvironmentId; readonly label: string },
    includeDisabled: boolean | undefined,
  ): Effect.fn.Return<{
    readonly bots: ReadonlyArray<BotMcpSummary>;
    readonly error?: BotMcpRemoteEnvironmentError;
  }> {
    const outcome = yield* forwarding
      .call(
        scope,
        BotListTool,
        peer.environmentId,
        includeDisabled !== undefined ? { includeDisabled } : {},
      )
      .pipe(Effect.timeoutOption(PEER_BOT_LIST_TIMEOUT), Effect.result);

    if (Result.isFailure(outcome)) {
      return {
        bots: [],
        error: {
          environmentId: peer.environmentId,
          environmentLabel: peer.label,
          error: outcome.failure.message,
        },
      };
    }
    if (Option.isNone(outcome.success)) {
      return {
        bots: [],
        error: {
          environmentId: peer.environmentId,
          environmentLabel: peer.label,
          error: "Timed out querying linked environment for bots.",
        },
      };
    }
    return {
      bots: outcome.success.value.bots.map((bot) =>
        enrichRemoteBot(bot, peer.environmentId, peer.label),
      ),
    };
  });

  const listAllRemoteBots = Effect.fnUntraced(function* (
    scope: McpInvocationContext.McpInvocationScope,
    forwarding: PeerForwarding.PeerForwarding["Service"],
    links: PeerLinks.PeerLinks["Service"],
    includeDisabled: boolean | undefined,
  ) {
    const peerNames = yield* links.names.pipe(Effect.orElseSucceed(() => [] as const));
    if (peerNames.length === 0) {
      return {
        bots: [] as ReadonlyArray<BotMcpSummary>,
        unreachableEnvironments: [] as ReadonlyArray<BotMcpRemoteEnvironmentError>,
      };
    }
    const results = yield* Effect.forEach(
      peerNames,
      (peer) => listRemoteBotsFromPeer(scope, forwarding, peer, includeDisabled),
      { concurrency: PEER_BOT_LIST_CONCURRENCY },
    );
    const bots: Array<BotMcpSummary> = [];
    const unreachableEnvironments: Array<BotMcpRemoteEnvironmentError> = [];
    for (const item of results) {
      bots.push(...item.bots);
      if (item.error !== undefined) {
        unreachableEnvironments.push(item.error);
      }
    }
    return { bots, unreachableEnvironments };
  });

  return {
    t3_bot_list: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const bots = yield* BotService.BotService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const localLabel = yield* readLocalEnvironmentLabel();

        const targetRemoteEnvId =
          input.environmentId !== undefined && input.environmentId !== scope.environmentId
            ? input.environmentId
            : undefined;

        if (targetRemoteEnvId !== undefined) {
          if (scope.linkedEnvironments === false) {
            return yield* PeerForwarding.linkedEnvironmentsOff;
          }
          if (scope.client?.linked === true) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "A linked environment cannot transitively query another machine's bots.",
            });
          }
          if (Option.isNone(forwardingOpt)) {
            return yield* new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "This environment cannot reach linked environments.",
            });
          }
          const peerLabel = Option.isSome(linksOpt)
            ? yield* linksOpt.value.get(targetRemoteEnvId).pipe(
                Effect.map((opt) =>
                  Option.isSome(opt) ? opt.value.label : String(targetRemoteEnvId),
                ),
                Effect.orElseSucceed(() => String(targetRemoteEnvId)),
              )
            : String(targetRemoteEnvId);
          const remote = yield* forwardingOpt.value.call(
            scope,
            BotListTool,
            targetRemoteEnvId,
            input.includeDisabled !== undefined ? { includeDisabled: input.includeDisabled } : {},
          );
          return {
            currentBotId: null,
            environmentId: targetRemoteEnvId,
            bots: remote.bots.map((bot) => enrichRemoteBot(bot, targetRemoteEnvId, peerLabel)),
          } satisfies BotMcpListResult;
        }

        const localResult = yield* bots
          .listBotsForMcp({
            callerThreadId: scope.thread?.threadId,
            includeDisabled: input.includeDisabled,
          })
          .pipe(Effect.mapError(mapBotError));
        const localBots = localResult.bots.map((bot) =>
          enrichLocalBot(bot, scope.environmentId, localLabel),
        );

        if (
          input.environmentId === scope.environmentId ||
          !(yield* canQueryLinkedPeers(scope, threads)) ||
          Option.isNone(forwardingOpt) ||
          Option.isNone(linksOpt)
        ) {
          return {
            currentBotId: localResult.currentBotId,
            environmentId: scope.environmentId,
            bots: localBots,
          } satisfies BotMcpListResult;
        }

        const remoteAgg = yield* listAllRemoteBots(
          scope,
          forwardingOpt.value,
          linksOpt.value,
          input.includeDisabled,
        );
        return {
          currentBotId: localResult.currentBotId,
          environmentId: scope.environmentId,
          bots: [...localBots, ...remoteAgg.bots],
          ...(remoteAgg.unreachableEnvironments.length > 0
            ? { unreachableEnvironments: remoteAgg.unreachableEnvironments }
            : {}),
        } satisfies BotMcpListResult;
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
        const threadScope = scope as McpInvocationContext.McpThreadInvocationScope;
        const bots = yield* BotService.BotService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const localLabel = yield* readLocalEnvironmentLabel();

        let targetRemoteEnvId: EnvironmentId | undefined =
          input.environmentId !== undefined && input.environmentId !== scope.environmentId
            ? input.environmentId
            : undefined;

        if (
          targetRemoteEnvId === undefined &&
          input.environmentId === undefined &&
          input.followUpThreadId !== undefined
        ) {
          const tracked = yield* bots
            .getDispatchedThread(input.followUpThreadId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (
            Option.isSome(tracked) &&
            tracked.value.targetEnvironmentId !== null &&
            tracked.value.targetEnvironmentId !== scope.environmentId
          ) {
            targetRemoteEnvId = tracked.value.targetEnvironmentId;
          }
        }

        if (targetRemoteEnvId === undefined && input.environmentId === undefined) {
          const query = input.targetBot.trim();
          const lowerQuery = query.toLowerCase();
          const localList = yield* bots
            .listBotsForMcp({
              callerThreadId: threadScope.thread.threadId,
              includeDisabled: true,
            })
            .pipe(Effect.mapError(mapBotError));
          const hasLocalMatch = localList.bots.some(
            (bot) => bot.botId === query || bot.name.trim().toLowerCase() === lowerQuery,
          );
          if (
            !hasLocalMatch &&
            (yield* canQueryLinkedPeers(scope, threads)) &&
            Option.isSome(forwardingOpt) &&
            Option.isSome(linksOpt)
          ) {
            const remoteAgg = yield* listAllRemoteBots(
              scope,
              forwardingOpt.value,
              linksOpt.value,
              true,
            );
            const exactRemote = remoteAgg.bots.filter((bot) => bot.botId === query);
            const matchedRemote =
              exactRemote.length > 0
                ? exactRemote
                : remoteAgg.bots.filter((bot) => bot.name.trim().toLowerCase() === lowerQuery);
            if (matchedRemote.length === 1 && matchedRemote[0]!.environmentId !== undefined) {
              targetRemoteEnvId = matchedRemote[0]!.environmentId;
            } else if (matchedRemote.length > 1) {
              const list = matchedRemote
                .map(
                  (bot) =>
                    `${bot.name} (${bot.botId}) on ${bot.environmentLabel ?? bot.environmentId} [${bot.environmentId}]`,
                )
                .join(", ");
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Multiple bots match "${query}" across linked environments: ${list}. Pass environmentId to disambiguate.`,
              });
            } else {
              const availableLocal = localList.bots
                .filter((bot) => bot.enabled && !bot.isSelf)
                .map((bot) => `${bot.name} (${bot.botId}, local)`);
              const availableRemote = remoteAgg.bots
                .filter((bot) => bot.enabled)
                .map(
                  (bot) =>
                    `${bot.name} (${bot.botId}, ${bot.environmentLabel ?? bot.environmentId} [${bot.environmentId}])`,
                );
              const available = [...availableLocal, ...availableRemote];
              const unreachableNote =
                remoteAgg.unreachableEnvironments.length > 0
                  ? ` Unreachable linked environments: ${remoteAgg.unreachableEnvironments.map((u) => `${u.environmentLabel} (${u.error})`).join("; ")}.`
                  : "";
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  available.length > 0
                    ? `Bot "${query}" not found. Available bots: ${available.join(", ")}.${unreachableNote}`
                    : `Bot "${query}" not found and no other enabled bots exist.${unreachableNote}`,
              });
            }
          }
        }

        if (targetRemoteEnvId === undefined) {
          const localAsk = yield* bots
            .askBot({
              callerThreadId: threadScope.thread.threadId,
              callerRuntimeMode: caller.limits.runtimeMode,
              localEnvironmentId: scope.environmentId,
              targetBot: input.targetBot,
              kind: input.kind ?? "question",
              message: input.message,
              title: input.title,
              followUpThreadId: input.followUpThreadId,
              linkForThread: (threadId, title) =>
                McpInvocationContext.threadLinkFor(scope, threadId, title),
            })
            .pipe(Effect.mapError(mapBotError));
          return {
            ...localAsk,
            environmentId: scope.environmentId,
            ...(localLabel !== undefined ? { environmentLabel: localLabel } : {}),
          } satisfies BotMcpAskResult;
        }

        if (scope.linkedEnvironments === false) {
          return yield* PeerForwarding.linkedEnvironmentsOff;
        }
        yield* assertNotLinked(caller, "collaborate with bots on linked environments");
        if (Option.isNone(forwardingOpt) || Option.isNone(remoteDelegationOpt)) {
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "This environment cannot reach linked environments.",
          });
        }

        const remoteEnvLabel = Option.isSome(linksOpt)
          ? yield* linksOpt.value.get(targetRemoteEnvId).pipe(
              Effect.map((opt) =>
                Option.isSome(opt) ? opt.value.label : String(targetRemoteEnvId),
              ),
              Effect.orElseSucceed(() => String(targetRemoteEnvId)),
            )
          : String(targetRemoteEnvId);

        const ctx = yield* bots
          .inspectCallerCollaborationContext({
            callerThreadId: threadScope.thread.threadId,
            localEnvironmentId: scope.environmentId,
          })
          .pipe(Effect.mapError(mapBotError));
        if (ctx.callerHopDepth + 1 > MAX_BOT_COLLABORATION_HOPS) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `Bot collaboration hop limit (${MAX_BOT_COLLABORATION_HOPS}) reached. Report back to your caller instead of delegating further.`,
          });
        }

        const peerRes = yield* forwardingOpt.value
          .call(scope, BotPeerAskTool, targetRemoteEnvId, {
            targetBot: input.targetBot,
            kind: input.kind ?? "question",
            message: input.message,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.followUpThreadId !== undefined
              ? { followUpThreadId: input.followUpThreadId }
              : {}),
            callerEnvironmentId: scope.environmentId,
            ...(localLabel !== undefined ? { callerEnvironmentLabel: localLabel } : {}),
            callerThreadId: threadScope.thread.threadId,
            ...(ctx.callerBot !== null ? { callerBotId: ctx.callerBot.id } : {}),
            callerName: ctx.callerName,
            originTrust: ctx.originTrust,
            callerHopDepth: ctx.callerHopDepth,
            ancestorBotKeys: [...ctx.ancestorBotKeys],
          })
          .pipe(
            Effect.mapError((error) =>
              isUnknownPeerAskTool(error)
                ? new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: `Linked environment "${remoteEnvLabel}" does not support cross-machine bot collaboration yet (t3_bot_peer_ask unavailable). Upgrade T3 Code on "${remoteEnvLabel}" and retry.`,
                  })
                : error,
            ),
          );

        const collabTitle = (
          input.title?.trim() ||
          `${ctx.callerName} → ${peerRes.targetBotName}: ${input.message.replace(/\s+/g, " ").trim()}`
        ).slice(0, 80);

        // Record before trackRemoteThread so subagent.updated preserves kind="bot_collaboration" and targetBotId.
        yield* bots
          .recordRemoteBotCollaboration({
            childThreadId: peerRes.threadId,
            callerThreadId: threadScope.thread.threadId,
            callerBotId: ctx.callerBot?.id ?? null,
            callerChannelId: Option.isSome(ctx.callerBinding)
              ? ctx.callerBinding.value.channelId
              : null,
            callerBindingId: Option.isSome(ctx.callerBinding) ? ctx.callerBinding.value.id : null,
            targetBotId: peerRes.targetBotId,
            targetProjectId: peerRes.targetProjectId,
            targetEnvironmentId: targetRemoteEnvId,
            targetEnvironmentLabel: remoteEnvLabel,
            title: collabTitle,
            hopDepth: peerRes.hopDepth,
          })
          .pipe(Effect.ignore);

        const runNonce = peerRes.runId ?? (yield* randomUuidV4);
        yield* remoteDelegationOpt.value.trackRemoteThread(threadScope, {
          environmentId: targetRemoteEnvId,
          environmentLabel: remoteEnvLabel,
          remoteThreadId: peerRes.threadId,
          remoteRunId: peerRes.runId ?? null,
          title: collabTitle,
          task: input.message,
          modelSelection: peerRes.modelSelection,
          clientKey: `bot-collab:${targetRemoteEnvId}:${peerRes.threadId}:${runNonce}`,
          queued: peerRes.queued,
        });

        const link = remoteThreadLink(scope, targetRemoteEnvId, peerRes.threadId, collabTitle);
        return {
          targetBotId: peerRes.targetBotId,
          targetBotName: peerRes.targetBotName,
          environmentId: targetRemoteEnvId,
          environmentLabel: remoteEnvLabel,
          threadId: peerRes.threadId,
          ...(peerRes.runId !== undefined ? { runId: peerRes.runId } : {}),
          link,
          kind: peerRes.kind,
          hopDepth: peerRes.hopDepth,
          status: peerRes.status,
          next: `End your turn; you will be woken automatically when ${peerRes.targetBotName} on ${remoteEnvLabel} replies. Do not poll.`,
        } satisfies BotMcpAskResult;
      }),
    ),

    t3_bot_peer_ask: McpToolAccess.startsThreads(
      () => ({}),
      (input, { runtimeMode, linkOrigin }) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          if (scope.client?.linked !== true) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "t3_bot_peer_ask is reserved for linked T3 Code environments.",
            });
          }
          const bots = yield* BotService.BotService;
          return yield* bots
            .askBotFromPeer({
              input,
              callerRuntimeMode: runtimeMode,
              localEnvironmentId: scope.environmentId,
              linkOrigin,
              linkForThread: (threadId, title) =>
                McpInvocationContext.threadLinkFor(scope, threadId, title),
            })
            .pipe(Effect.mapError(mapBotError));
        }),
      "stamped",
    ),
  } satisfies McpToolAccess.Handlers<typeof BotToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(BotToolkit, buildHandlers);
