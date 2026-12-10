import {
  type BotCollaborationKind,
  type BotId,
  type BotProfile,
  type BotSenderTrust,
  type EnvironmentId,
  IsoDateTime,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type OrchestratorMcpFailure,
  type RunId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { subagentHoldsCompletion } from "@t3tools/provider-core/server/subagentProjection";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type * as BotStore from "./BotStore.ts";
import type { BotToolActivity } from "./ChannelAdapter.ts";

export const MAX_BOT_COLLABORATION_HOPS = 3;

export const isPermanentRemoteCollabFailure = (error: OrchestratorMcpFailure): boolean =>
  error.code === "capability_denied" ||
  error.code === "thread_not_found" ||
  error.code === "run_not_found";

export const botChainKey = (
  environmentId: EnvironmentId | null | undefined,
  botId: BotId,
): string => (environmentId ? `${environmentId}:${botId}` : String(botId));

const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

export function narrowRuntimeMode(...modes: ReadonlyArray<RuntimeMode | undefined>): RuntimeMode {
  let effective: RuntimeMode = "full-access";
  for (const mode of modes) {
    if (mode !== undefined && RUNTIME_MODE_RANK[mode] < RUNTIME_MODE_RANK[effective]) {
      effective = mode;
    }
  }
  return effective;
}

export function formatBotCollaborationEnvelope(input: {
  readonly fromName: string;
  readonly kind: BotCollaborationKind;
  readonly trust: BotSenderTrust;
  readonly hopDepth: number;
  readonly maxHops: number;
  readonly chain?: ReadonlyArray<string> | undefined;
  readonly body: string;
}): string {
  const safeFrom = input.fromName.replace(/[|\r\n]/g, " ").trim() || "T3 Code";
  const safeChain =
    input.chain && input.chain.length > 0
      ? ` | chain: ${input.chain
          .map((entry) => entry.replace(/[|,\r\n\]]/g, "").trim())
          .filter((entry) => entry.length > 0)
          .join(",")}`
      : "";
  return `[bot_collaboration | from: ${safeFrom} | kind: ${input.kind} | trust: ${input.trust} | hop: ${input.hopDepth}/${input.maxHops}${safeChain}]\n\n${input.body}`;
}

const BOT_COLLAB_HEADER_PATTERN =
  /\[bot_collaboration\s*\|\s*from:\s*[^|\r\n]+?\s*\|\s*kind:\s*(?:question|handoff)\s*\|\s*trust:\s*([a-z0-9_-]+)\s*\|\s*hop:\s*(\d+)\/\d+(?:\s*\|\s*chain:\s*([^\]\r\n]+))?\]/i;

export function parseBotCollaborationHeader(text: string): {
  readonly trust: BotSenderTrust;
  readonly hopDepth: number;
  readonly chain: ReadonlyArray<string>;
} | null {
  const match = BOT_COLLAB_HEADER_PATTERN.exec(text);
  if (!match) return null;
  const rawTrust = (match[1] ?? "").toLowerCase();
  const trust: BotSenderTrust =
    rawTrust === "guest" ? "guest" : rawTrust === "trusted" ? "trusted" : "owner";
  const hopDepth = Number.parseInt(match[2] ?? "0", 10);
  const chain = (match[3] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return {
    trust,
    hopDepth: Number.isFinite(hopDepth) && hopDepth >= 0 ? hopDepth : 0,
    chain,
  };
}

export function extractMentionedBots(
  text: string,
  profiles: ReadonlyArray<BotProfile>,
  excludeBotId?: BotId,
): ReadonlyArray<BotProfile> {
  if (!text.includes("@")) return [];
  const lower = text.toLowerCase();
  const matched: Array<BotProfile> = [];
  const seen = new Set<BotId>();
  const sorted = [...profiles]
    .filter((p) => p.enabled && p.id !== excludeBotId && p.name.trim().length > 0)
    .sort((a, b) => b.name.length - a.name.length);
  for (const profile of sorted) {
    const cleanName = profile.name.trim().toLowerCase();
    const tokens = [`@"${cleanName}"`, `@${cleanName}`];
    for (const token of tokens) {
      let idx = lower.indexOf(token);
      while (idx !== -1) {
        const prevChar = idx === 0 ? " " : lower[idx - 1]!;
        const nextChar = lower[idx + token.length];
        const nextAfterDot = lower[idx + token.length + 1];
        const leftOk = !/[a-z0-9._+-]/i.test(prevChar);
        const rightOk =
          token.endsWith('"') ||
          nextChar === undefined ||
          (!/[a-z0-9_-]/i.test(nextChar) &&
            !(nextChar === "." && nextAfterDot !== undefined && /[a-z0-9]/i.test(nextAfterDot)));
        if (leftOk && rightOk && !seen.has(profile.id)) {
          seen.add(profile.id);
          matched.push(profile);
          break;
        }
        idx = lower.indexOf(token, idx + token.length);
      }
      if (seen.has(profile.id)) break;
    }
  }
  return matched;
}

export function summarizeTurnItem(item: OrchestrationV2TurnItem): BotToolActivity | null {
  const status: BotToolActivity["status"] =
    item.status === "failed" ? "failed" : item.status === "completed" ? "completed" : "running";
  switch (item.type) {
    case "command_execution":
      return { label: `命令: ${item.input.slice(0, 60)}`, status };
    case "file_change":
      return { label: `修改文件: ${item.fileName}`, status };
    case "dynamic_tool":
      return { label: `工具: ${item.toolName ?? "tool"}`, status };
    case "web_search":
      return { label: `搜索: ${(item.patterns?.[0] ?? "").slice(0, 50)}`, status };
    default:
      return null;
  }
}

export function extractFinalAssistantText(
  projection: Awaited<
    ReturnType<ProjectionStore.ProjectionStoreV2["Service"]["getThreadProjection"]>
  > extends Effect.Effect<infer A, any, any>
    ? A
    : never,
  runId: RunId,
): string {
  const runMessages = projection.messages.filter(
    (msg) => msg.role === "assistant" && msg.runId === runId && msg.text.trim().length > 0,
  );
  if (runMessages.length > 0) {
    return runMessages.map((msg) => msg.text.trim()).join("\n\n");
  }
  const latest = [...projection.messages]
    .reverse()
    .find((msg) => msg.role === "assistant" && msg.text.trim().length > 0);
  return latest?.text.trim() ?? "";
}

const BOT_ENVELOPE_PREFIX =
  /^(?:\[bot_instructions\]\r?\n[\s\S]*?\r?\n\[\/bot_instructions\]\r?\n\r?\n)?(?:\[mentioned_bots:[^\r\n]*\]\r?\n\r?\n)?(?:\[(?:channel_sender|bot_collaboration|bot_room)[^\r\n]*\]\r?\n\r?\n)?(?:\[(?:recent_group_context|quoted_message|room_transcript|room_rules)\]\r?\n[\s\S]*?\r?\n\[\/(?:recent_group_context|quoted_message|room_transcript|room_rules)\]\r?\n\r?\n)*/i;

export function stripBotEnvelopes(rawText: string): string {
  return rawText.replace(BOT_ENVELOPE_PREFIX, "").trim();
}

export function extractSessionRolloverHighlights(
  projection: Awaited<
    ReturnType<ProjectionStore.ProjectionStoreV2["Service"]["getThreadProjection"]>
  > extends Effect.Effect<infer A, any, any>
    ? A
    : never,
): ReadonlyArray<string> {
  const highlights: Array<string> = [];
  for (let i = 0; i < projection.messages.length; i += 1) {
    const msg = projection.messages[i]!;
    if (msg.role !== "user" || msg.createdBy === "system") continue;
    const cleanUser = stripBotEnvelopes(msg.text);
    if (cleanUser.length === 0) continue;
    let reply = "";
    for (let j = i + 1; j < projection.messages.length; j += 1) {
      const candidate = projection.messages[j]!;
      if (candidate.role === "user") break;
      if (candidate.role === "assistant" && candidate.text.trim().length > 0) {
        reply = candidate.text.trim();
      }
    }
    const shortQ = cleanUser.replace(/\s+/g, " ").slice(0, 70);
    const shortA = reply.replace(/\s+/g, " ").slice(0, 70);
    highlights.push(shortA.length > 0 ? `${shortQ} -> ${shortA}` : shortQ);
  }
  return highlights.slice(-4);
}

export const hasActiveBotChildWork = Effect.fn("BotExecutionBridge.hasActiveBotChildWork")(
  function* (params: {
    readonly threadId: ThreadId;
    readonly projection:
      | Pick<OrchestrationV2ThreadProjection, "runs" | "messages" | "subagents" | "providerThreads">
      | null
      | undefined;
    readonly settledRunId?: RunId | undefined;
    readonly store: BotStore.BotStore["Service"];
    readonly threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">;
    readonly onSnapshotChanged?: () => Effect.Effect<void>;
    readonly healDeletedChildren?: boolean;
  }): Effect.fn.Return<boolean> {
    const { threadId, projection, settledRunId, store, threads } = params;
    const healDeletedChildren = params.healDeletedChildren !== false;

    const subagents = projection?.subagents ?? [];
    if (subagents.some(subagentHoldsCompletion)) {
      return true;
    }
    const providerThreads = projection?.providerThreads ?? [];
    if (
      providerThreads.some((thread) =>
        backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []),
      )
    ) {
      return true;
    }

    // If a fast child already completed and queued a wake/continuation run before run 1 finalized,
    // keep settlement deferred until that wake run finishes.
    const runs = projection?.runs ?? [];
    const messages = projection?.messages ?? [];
    const settledRun =
      settledRunId === undefined ? undefined : runs.find((r) => r.id === settledRunId);
    for (const run of runs) {
      if (run.id === settledRunId) continue;
      if (settledRun !== undefined && run.ordinal <= settledRun.ordinal) continue;
      const isHeld = run.status === "queued" && run.queueHeld === true;
      if (ThreadManagement.isTerminalRunStatus(run.status) || isHeld) continue;
      if (run.restartContinuationOfRunId !== undefined) return true;
      if (String(run.userMessageId ?? "").startsWith("bot-wake-msg:")) return true;
      const triggerMsg = messages.find(
        (m) => m.id === run.userMessageId || (m.role === "user" && m.runId === run.id),
      );
      if (
        triggerMsg !== undefined &&
        (String(triggerMsg.id).startsWith("bot-wake-msg:") ||
          triggerMsg.delegatedCompletion !== undefined)
      ) {
        return true;
      }
    }

    const dispatchedChildren = yield* store
      .listDispatchedByRoot(threadId)
      .pipe(Effect.orElseSucceed(() => [] as const));
    let healedAny = false;
    let foundLiveChild = false;
    for (const child of dispatchedChildren) {
      if (child.status !== "running" || child.childThreadId === threadId) continue;
      if (child.targetEnvironmentId !== null) {
        const matchingRemote = subagents.find(
          (subagent) => subagent.remoteChild?.threadId === child.childThreadId,
        );
        if (matchingRemote !== undefined && !subagentHoldsCompletion(matchingRemote)) {
          continue;
        }
        foundLiveChild = true;
        break;
      }
      const childShell = yield* threads
        .getThreadShell(child.childThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (childShell === null || childShell.deletedAt !== null) {
        if (healDeletedChildren) {
          const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
          yield* store
            .upsertDispatchedThread({ ...child, status: "cancelled", updatedAt: nowIso })
            .pipe(Effect.ignore);
          healedAny = true;
        }
        continue;
      }
      foundLiveChild = true;
      break;
    }
    if (healedAny && params.onSnapshotChanged !== undefined) {
      yield* params.onSnapshotChanged().pipe(Effect.ignore);
    }
    return foundLiveChild;
  },
);
