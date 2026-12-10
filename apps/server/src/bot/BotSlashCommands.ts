import {
  BotBindingId,
  type BotChannel,
  type BotId,
  type BotProfile,
  type BotSenderTrust,
  CommandId,
  IsoDateTime,
  type ModelSelection,
  type ProjectId,
  ProviderInstanceId,
  type RuntimeMode,
  type ThreadId,
  type ThreadToolOverrides,
  isRuntimeModeAbove,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import type * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import type * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { effectiveRuntimeModeCeiling, type ParsedSlashCommand } from "./BotRouter.ts";
import type * as BotStore from "./BotStore.ts";
import type * as BotWorkspaceService from "./BotWorkspaceService.ts";
import type { BotChannelAdapter, BotReplyTarget } from "./ChannelAdapter.ts";

export interface BotSlashCommandDeps {
  readonly store: BotStore.BotStore["Service"];
  readonly workspace: BotWorkspaceService.BotWorkspaceService["Service"];
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly launches: ThreadLaunch.ThreadLaunchService["Service"];
  readonly projects: ProjectService.ProjectService["Service"];
  readonly providers: ProviderRegistry.ProviderRegistry["Service"];
  readonly managedPolicy: ManagedPolicy.ManagedPolicy["Service"];
  readonly freshThreadConversationKeys: Set<string>;
  readonly captureSessionHighlightsIntoMemory: (
    botId: BotId,
    threadId: ThreadId,
    dateIso: string,
  ) => Effect.Effect<void>;
  readonly resolveBotToolOverrides: (
    profile: BotProfile,
    projectId: ProjectId,
  ) => Effect.Effect<ThreadToolOverrides | undefined>;
  readonly onSnapshotChanged: () => Effect.Effect<void>;
}

export function makeBotSlashCommandHandler(deps: BotSlashCommandDeps) {
  const {
    store,
    workspace,
    threads,
    launches,
    projects,
    providers,
    managedPolicy,
    freshThreadConversationKeys,
    captureSessionHighlightsIntoMemory,
    resolveBotToolOverrides,
    onSnapshotChanged,
  } = deps;

  return Effect.fn("BotSlashCommands.handleSlashCommand")(function* (cmdInput: {
    readonly command: ParsedSlashCommand;
    readonly profile: BotProfile;
    readonly channel: BotChannel;
    readonly adapter: BotChannelAdapter;
    readonly target: BotReplyTarget;
    readonly conversationKey: string;
    readonly senderTrust: BotSenderTrust;
    readonly existingBinding: Option.Option<BotStore.StoredBotSessionBinding>;
  }) {
    const { command, profile, channel, adapter, target, senderTrust, existingBinding } = cmdInput;
    switch (command.name) {
      case "help": {
        yield* adapter
          .sendText(
            target,
            [
              `🤖 **${profile.name}** 可用指令：`,
              `- \`/new\`: 开启新的 Bot 主会话（自动把旧会话要点写入 MEMORY.md）`,
              `- \`/remember <内容>\`: 写入一条长期记忆到 MEMORY.md`,
              `- \`/status\`: 查看当前会话、模型、权限与派发任务状态`,
              `- \`/project <名称>\`: 切换当前会话默认项目`,
              `- \`/model <模型名>\`: 切换当前会话模型`,
              `- \`/mode <approval|auto|full>\`: 调整权限模式（受渠道天花板限制）`,
              `- \`/stop\`: 停止当前正在执行的任务`,
            ].join("\n"),
          )
          .pipe(Effect.ignore);
        return;
      }
      case "remember": {
        if (senderTrust === "guest") {
          yield* adapter.sendText(target, "仅机主可写入长期记忆。").pipe(Effect.ignore);
          return;
        }
        if (!command.arg) {
          yield* adapter
            .sendText(target, "用法：/remember <需要长期记住的偏好、项目别名或关键信息>")
            .pipe(Effect.ignore);
          return;
        }
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        yield* workspace
          .appendMemoryNote({ botId: profile.id, note: command.arg, dateIso: nowIso })
          .pipe(Effect.ignore);
        yield* adapter.sendText(target, `已写入 MEMORY.md：${command.arg}`).pipe(Effect.ignore);
        return;
      }
      case "new": {
        const nowIso = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
        if (Option.isSome(existingBinding)) {
          yield* captureSessionHighlightsIntoMemory(
            profile.id,
            existingBinding.value.threadId,
            nowIso,
          );
        }
        const ensuredWs = yield* workspace
          .ensureWorkspace({
            botId: profile.id,
            name: profile.name,
            existingProjectId: profile.workspaceProjectId,
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              projectId: profile.workspaceProjectId,
              workspaceRoot: workspace.workspacePath(profile.id),
            })),
          );
        const policyCeiling = managedPolicy.document?.limits?.maxRuntimeMode;
        const runtimeMode = effectiveRuntimeModeCeiling({
          profileMax: profile.maxRuntimeMode,
          channel,
          chatKind: target.chatKind,
          policyCeiling,
        });
        const toolOverrides = yield* resolveBotToolOverrides(profile, ensuredWs.projectId);
        const launched = yield* launches
          .launch({
            commandId: CommandId.make(`bot-new:${yield* randomUuidV4}`),
            projectId: ensuredWs.projectId,
            title: profile.name,
            titleRenamed: false,
            modelSelection: profile.defaultModelSelection,
            runtimeMode,
            interactionMode: "default",
            ...(toolOverrides === undefined ? {} : { toolOverrides }),
            workspaceStrategy: { type: "root" },
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(Effect.result);

        if (Option.isSome(existingBinding)) {
          yield* store.archiveBinding(existingBinding.value.id).pipe(Effect.ignore);
        }

        if (Result.isSuccess(launched)) {
          const mirrorDefault = Option.isSome(existingBinding)
            ? existingBinding.value.mirrorClientTurns
            : channel.config.kind === "feishu"
              ? channel.config.mirrorClientTurns
              : false;
          yield* store
            .upsertBinding({
              id: BotBindingId.make(`bind:${yield* randomUuidV4}`),
              botId: profile.id,
              channelId: channel.id,
              conversationKey: cmdInput.conversationKey,
              threadId: launched.success.threadId,
              chatKind: target.chatKind,
              displayLabel: Option.isSome(existingBinding)
                ? existingBinding.value.displayLabel
                : `${channel.name} · ${target.chatKind === "group" ? "群聊" : "私聊"}`,
              overrideProjectId: null,
              overrideEnvironmentId: null,
              overrideModelSelection: null,
              overrideRuntimeMode: null,
              replyContext: target.replyContext,
              mirrorClientTurns: mirrorDefault,
              turnCount: 0,
              lastActiveAt: nowIso,
              archivedAt: null,
            })
            .pipe(Effect.ignore);
          yield* onSnapshotChanged().pipe(Effect.ignore);
          yield* adapter
            .sendText(target, "已开启新会话，下一条消息将在新会话中进行（T3 Bot 页面将同步切换）。")
            .pipe(Effect.ignore);
          return;
        }

        freshThreadConversationKeys.add(`${channel.id}::${cmdInput.conversationKey}`);
        yield* onSnapshotChanged().pipe(Effect.ignore);
        yield* adapter
          .sendText(target, "已重置当前会话，下一条消息将开启新的 Thread。")
          .pipe(Effect.ignore);
        return;
      }
      case "stop": {
        if (Option.isNone(existingBinding)) {
          yield* adapter.sendText(target, "当前没有活跃会话。").pipe(Effect.ignore);
          return;
        }
        yield* threads
          .forceStopThread({
            threadId: existingBinding.value.threadId,
          })
          .pipe(Effect.ignore);
        yield* adapter.sendText(target, "已请求终止当前任务。").pipe(Effect.ignore);
        return;
      }
      case "status": {
        const model =
          Option.isSome(existingBinding) && existingBinding.value.overrideModelSelection !== null
            ? existingBinding.value.overrideModelSelection.model
            : profile.defaultModelSelection.model;
        const modeCeiling = effectiveRuntimeModeCeiling({
          profileMax: profile.maxRuntimeMode,
          channel,
          chatKind: target.chatKind,
          policyCeiling: managedPolicy.document?.limits?.maxRuntimeMode,
        });
        const dispatched = Option.isSome(existingBinding)
          ? yield* store
              .listDispatchedByRoot(existingBinding.value.threadId)
              .pipe(Effect.orElseSucceed(() => []))
          : [];
        const runningSub = dispatched.filter((d) => d.status === "running").length;
        yield* adapter
          .sendText(
            target,
            [
              `🤖 Bot: ${profile.name}`,
              `模型: ${model}`,
              `权限天花板: ${modeCeiling}`,
              `当前会话: ${Option.isSome(existingBinding) ? existingBinding.value.threadId : "未建立（发消息即创建）"}`,
              `轮次: ${Option.isSome(existingBinding) ? existingBinding.value.turnCount : 0}`,
              `派发子任务: ${runningSub} 运行中 / ${dispatched.length} 总计`,
            ].join("\n"),
          )
          .pipe(Effect.ignore);
        return;
      }
      case "project": {
        if (senderTrust === "guest") {
          yield* adapter.sendText(target, "仅机主可切换会话项目。").pipe(Effect.ignore);
          return;
        }
        const snap = yield* projects.snapshot.pipe(Effect.orElseSucceed(() => null));
        if (!snap) {
          yield* adapter.sendText(target, "无法读取项目列表。").pipe(Effect.ignore);
          return;
        }
        const activeProjects = snap.projects.filter((p) => p.deletedAt === null);
        if (!command.arg) {
          const lines = activeProjects.slice(0, 15).map((p) => `- ${p.title} (${p.id})`);
          yield* adapter.sendText(target, `可选项目：\n${lines.join("\n")}`).pipe(Effect.ignore);
          return;
        }
        const query = command.arg.toLowerCase();
        const found = activeProjects.find(
          (p) => p.id.toLowerCase() === query || p.title.toLowerCase().includes(query),
        );
        if (!found) {
          yield* adapter.sendText(target, `未找到匹配项目：${command.arg}`).pipe(Effect.ignore);
          return;
        }
        if (Option.isSome(existingBinding)) {
          yield* store
            .upsertBinding({ ...existingBinding.value, overrideProjectId: found.id })
            .pipe(Effect.ignore);
        }
        yield* adapter.sendText(target, `已切换默认项目为：${found.title}`).pipe(Effect.ignore);
        return;
      }
      case "model": {
        if (senderTrust === "guest") {
          yield* adapter.sendText(target, "仅机主可切换模型。").pipe(Effect.ignore);
          return;
        }
        if (!command.arg) {
          const allProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
          const names = allProviders.flatMap((p) =>
            p.models.slice(0, 4).map((m) => `${p.instanceId}/${m.slug}`),
          );
          yield* adapter
            .sendText(target, `可用模型示例：\n${names.slice(0, 12).join("\n")}`)
            .pipe(Effect.ignore);
          return;
        }
        const allProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
        const q = command.arg.toLowerCase();
        let matched: ModelSelection | null = null;
        for (const p of allProviders) {
          for (const m of p.models) {
            const full = `${p.instanceId}/${m.slug}`.toLowerCase();
            if (full === q || m.slug.toLowerCase() === q || m.slug.toLowerCase().includes(q)) {
              matched = { instanceId: ProviderInstanceId.make(p.instanceId), model: m.slug };
              break;
            }
          }
          if (matched) break;
        }
        if (!matched) {
          yield* adapter.sendText(target, `未找到模型：${command.arg}`).pipe(Effect.ignore);
          return;
        }
        if (Option.isSome(existingBinding)) {
          yield* store
            .upsertBinding({ ...existingBinding.value, overrideModelSelection: matched })
            .pipe(Effect.ignore);
        }
        yield* adapter.sendText(target, `已切换模型为：${matched.model}`).pipe(Effect.ignore);
        return;
      }
      case "mode": {
        if (senderTrust === "guest") {
          yield* adapter.sendText(target, "仅机主可调整权限模式。").pipe(Effect.ignore);
          return;
        }
        const alias = command.arg.toLowerCase();
        const requested: RuntimeMode | null =
          alias === "approval" || alias === "approval-required"
            ? "approval-required"
            : alias === "auto" || alias === "auto-accept-edits"
              ? "auto-accept-edits"
              : alias === "full" || alias === "full-access"
                ? "full-access"
                : null;
        if (!requested) {
          yield* adapter.sendText(target, "用法：/mode approval | auto | full").pipe(Effect.ignore);
          return;
        }
        const ceiling = effectiveRuntimeModeCeiling({
          profileMax: profile.maxRuntimeMode,
          channel,
          chatKind: target.chatKind,
          policyCeiling: managedPolicy.document?.limits?.maxRuntimeMode,
        });
        if (isRuntimeModeAbove(requested, ceiling)) {
          yield* adapter
            .sendText(target, `拒绝提权：当前渠道权限天花板为 ${ceiling}。`)
            .pipe(Effect.ignore);
          return;
        }
        if (Option.isSome(existingBinding)) {
          yield* store
            .upsertBinding({ ...existingBinding.value, overrideRuntimeMode: requested })
            .pipe(Effect.ignore);
        }
        yield* adapter.sendText(target, `已调整权限模式为：${requested}`).pipe(Effect.ignore);
        return;
      }
      case "env": {
        yield* adapter
          .sendText(
            target,
            "当前运行在宿主机环境；Bot 会通过已互联的 Peer Links 自动跨机调度任务。",
          )
          .pipe(Effect.ignore);
        return;
      }
    }
  });
}
