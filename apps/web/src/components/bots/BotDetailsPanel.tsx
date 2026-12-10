import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  botScopedKey,
  type ScopedBotCollaboration,
  type ScopedBotProfile,
} from "@t3tools/client-runtime/state/bots";
import type {
  BotDispatchedThreadSummary,
  EnvironmentId,
  RuntimeMode,
  ScopedThreadRef,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftRightIcon,
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  FileTextIcon,
  Link2OffIcon,
  MessageSquareIcon,
  PlusIcon,
  RadioIcon,
  SettingsIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { type ComponentProps, useEffect, useRef, useState } from "react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { openSideThread } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTime } from "../../timestampFormat";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  ThreadRelationshipIcon,
  threadRelationshipStatusLabel,
} from "../chat/ThreadRelationshipIcon";
import { getDisplayModelName } from "../chat/providerIconUtils";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { Button } from "../ui/button";
import { SectionHeaderStatus } from "../ui/collapsible-section-header";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { BotAvatar } from "./BotAvatar";
import { BotParentThreadSection } from "./BotParentThreadSection";

const INITIAL_VISIBLE_TASKS = 6;
const PAGE_INCREMENT = 12;

const BOT_WORKSPACE_FILES = ["SOUL.md", "MEMORY.md", "IDENTITY.md", "PREFERENCES.md"] as const;

function compactRuntimeModeLabel(gt: ReturnType<typeof useGT>, mode: RuntimeMode): string {
  switch (mode) {
    case "approval-required":
      return gt`Approval`;
    case "auto-accept-edits":
      return gt`Auto-accept`;
    case "full-access":
      return gt`Full access`;
    default:
      return mode;
  }
}

function BotCollaborationRow({
  activeThreadRef,
  collab,
  effectiveStatus,
  environmentId,
  envLabelById,
  onOpenLocalCollab,
  resolvedTitle,
  shell,
}: {
  readonly activeThreadRef: ScopedThreadRef;
  readonly collab: ScopedBotCollaboration;
  readonly effectiveStatus: ScopedBotCollaboration["status"];
  readonly environmentId: EnvironmentId;
  readonly envLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly onOpenLocalCollab: (
    collab: ScopedBotCollaboration,
    intent: Parameters<typeof openSideThread>[0]["intent"],
  ) => void;
  readonly resolvedTitle: string | undefined;
  readonly shell: EnvironmentThreadShell | undefined;
}) {
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const targetEnv = collab.targetEnvironmentId;
  const isRemote = targetEnv !== environmentId;
  const isOutbound = collab.direction === "outbound";
  const counterpartyAvatar = isOutbound ? collab.targetBotAvatar : collab.callerBotAvatar;
  const counterpartyName = isOutbound
    ? (collab.targetBotName ?? collab.targetBotId ?? gt`Bot`)
    : (collab.callerName ?? collab.callerBotId ?? gt`Caller`);
  const counterpartyEnvId = isOutbound ? collab.targetEnvironmentId : collab.callerEnvironmentId;
  const counterpartyMachine = isOutbound
    ? (collab.targetEnvironmentLabel ?? envLabelById.get(targetEnv) ?? null)
    : (collab.callerEnvironmentLabel ??
      (counterpartyEnvId !== null ? (envLabelById.get(counterpartyEnvId) ?? null) : null));
  const isCrossMachinePeer = counterpartyEnvId !== null && counterpartyEnvId !== environmentId;
  const peerLabel = isOutbound ? `→ ${counterpartyName}` : `← ${counterpartyName}`;
  const hoverPeerLabel =
    isCrossMachinePeer && counterpartyMachine ? `${peerLabel} (${counterpartyMachine})` : peerLabel;
  const taskTitle = shell?.title ?? resolvedTitle ?? collab.title ?? peerLabel;
  const remoteMachineLabel =
    collab.targetEnvironmentLabel ?? envLabelById.get(targetEnv) ?? String(targetEnv);
  const linkedOpener = useLinkedThreadOpener(
    activeThreadRef,
    isRemote
      ? { environmentId: targetEnv, threadId: collab.childThreadId, label: remoteMachineLabel }
      : undefined,
    taskTitle,
  );
  const needsAttention =
    collab.awaitingInput ||
    shell?.hasPendingApprovals === true ||
    shell?.hasPendingUserInput === true;
  const statusLabel = needsAttention
    ? shell?.hasPendingUserInput && !shell?.hasPendingApprovals
      ? gt`Input needed`
      : gt`Approval needed`
    : threadRelationshipStatusLabel(effectiveStatus);
  const isRunning = effectiveStatus === "running";
  const panelAvailable = isRemote ? linkedOpener?.mode === "linked" : true;
  const openHandler = isRemote
    ? (intent: Parameters<typeof openSideThread>[0]["intent"]) => {
        if (linkedOpener) {
          linkedOpener.open(intent);
        } else {
          onOpenLocalCollab(collab, intent);
        }
      }
    : (intent: Parameters<typeof openSideThread>[0]["intent"]) => onOpenLocalCollab(collab, intent);

  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          delay={250}
          render={
            <ThreadDetailsControl
              aria-label={gt`Open ${{ title: taskTitle }}`}
              {...trigger(openHandler, {
                panel: panelAvailable,
              })}
            />
          }
        >
          {needsAttention ? (
            <ShieldAlertIcon className="size-4 shrink-0 text-warning" />
          ) : counterpartyAvatar ? (
            <BotAvatar
              avatar={counterpartyAvatar}
              className="shrink-0"
              size={16}
              state={isRunning ? "thinking" : "idle"}
            />
          ) : isRunning ? (
            <Spinner className="size-4 shrink-0" />
          ) : (
            <BotIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
            {taskTitle}
          </span>
          <span
            className={cn(
              "max-w-28 shrink-0 truncate text-2xs font-normal",
              needsAttention ? "font-medium text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {needsAttention ? gt`Approval` : peerLabel}
          </span>
        </TooltipTrigger>
        <ThreadHoverCardPopup>
          <span className="block font-medium">{taskTitle}</span>
          <span className="block text-muted-foreground">
            <T>
              Bot collaboration · <Var>{hoverPeerLabel}</Var> · <Var>{statusLabel}</Var>
            </T>
          </span>
          <span className="mt-1 block text-2xs text-muted-foreground/80">
            {isRemote && linkedOpener?.mode === "direct" ? (
              <T>
                Open on <Var>{remoteMachineLabel}</Var>
              </T>
            ) : (
              <T>Click to inspect side by side</T>
            )}
          </span>
        </ThreadHoverCardPopup>
      </Tooltip>
    </li>
  );
}

function BotDispatchedTaskRow({
  activeThreadRef,
  effectiveStatus,
  environmentId,
  envLabelById,
  onOpenLocalTask,
  projectTitle,
  provider,
  resolvedTitle,
  shell,
  task,
}: {
  readonly activeThreadRef: ScopedThreadRef;
  readonly effectiveStatus: BotDispatchedThreadSummary["status"];
  readonly environmentId: EnvironmentId;
  readonly envLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly onOpenLocalTask: (
    task: BotDispatchedThreadSummary,
    intent: Parameters<typeof openSideThread>[0]["intent"],
  ) => void;
  readonly projectTitle: string | undefined;
  readonly provider: ServerProvider | undefined;
  readonly resolvedTitle: string | undefined;
  readonly shell: EnvironmentThreadShell | undefined;
  readonly task: BotDispatchedThreadSummary;
}) {
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const targetEnv = task.targetEnvironmentId ?? environmentId;
  const isRemote = targetEnv !== environmentId;
  const remoteMachineLabel =
    task.targetEnvironmentLabel ?? envLabelById.get(targetEnv) ?? String(targetEnv);
  const sourceLabel = isRemote ? remoteMachineLabel : (projectTitle ?? task.targetProjectId);
  const taskTitle = shell?.title ?? resolvedTitle ?? task.title ?? sourceLabel;
  const linkedOpener = useLinkedThreadOpener(
    activeThreadRef,
    isRemote
      ? { environmentId: targetEnv, threadId: task.childThreadId, label: remoteMachineLabel }
      : undefined,
    taskTitle,
  );
  const needsAttention =
    task.awaitingInput ||
    shell?.hasPendingApprovals === true ||
    shell?.hasPendingUserInput === true;
  const statusLabel = needsAttention
    ? shell?.hasPendingApprovals
      ? gt`Approval needed`
      : gt`Input needed`
    : threadRelationshipStatusLabel(effectiveStatus);
  const isRunning = effectiveStatus === "running";
  const panelAvailable = isRemote ? linkedOpener?.mode === "linked" : true;
  const openHandler = isRemote
    ? (intent: Parameters<typeof openSideThread>[0]["intent"]) => {
        if (linkedOpener) {
          linkedOpener.open(intent);
        } else {
          onOpenLocalTask(task, intent);
        }
      }
    : (intent: Parameters<typeof openSideThread>[0]["intent"]) => onOpenLocalTask(task, intent);

  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          delay={250}
          render={
            <ThreadDetailsControl
              aria-label={gt`Open ${{ title: taskTitle }}`}
              {...trigger(openHandler, {
                panel: panelAvailable,
              })}
            />
          }
        >
          {needsAttention ? (
            <ShieldAlertIcon className="size-4 shrink-0 text-warning" />
          ) : isRunning ? (
            <Spinner className="size-4 shrink-0" />
          ) : (
            <ThreadRelationshipIcon
              driver={provider?.driver}
              provider={provider}
              status={effectiveStatus}
            />
          )}
          <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
            {taskTitle}
          </span>
          <span
            className={cn(
              "max-w-24 shrink-0 truncate text-2xs font-normal",
              needsAttention ? "font-medium text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {needsAttention ? gt`Approval` : sourceLabel}
          </span>
        </TooltipTrigger>
        <ThreadHoverCardPopup>
          <span className="block font-medium">{taskTitle}</span>
          <span className="block text-muted-foreground">
            {isRemote ? (
              <T>
                on <Var>{remoteMachineLabel}</Var> · <Var>{statusLabel}</Var>
              </T>
            ) : (
              <>
                {sourceLabel} · {statusLabel}
              </>
            )}
          </span>
          <span className="mt-1 block text-2xs text-muted-foreground/80">
            {isRemote && linkedOpener?.mode === "direct" ? (
              <T>
                Open on <Var>{remoteMachineLabel}</Var>
              </T>
            ) : (
              <T>Click to inspect side by side</T>
            )}
          </span>
        </ThreadHoverCardPopup>
      </Tooltip>
    </li>
  );
}

interface BotDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  "anchor" | "handle"
> {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bot: ScopedBotProfile;
}

export function BotDetailsPanel({
  anchor,
  handle,
  environmentId,
  threadId,
  bot,
}: BotDetailsPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const activeThreadRef = scopeThreadRef(environmentId, threadId);
  const aggregatedBots = useAtomValue(botClients.aggregated);
  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const setMirroring = useAtomCommand(botClients.setMirroring, { reportFailure: false });
  const unbindSession = useAtomCommand(botClients.unbindSession, { reportFailure: false });
  const activeChannelBadge = aggregatedBots.threadBadges.get(botScopedKey(environmentId, threadId));
  const activeDirectBinding =
    bot.bindings.find((binding) => binding.chatKind === "direct") ?? bot.bindings[0] ?? null;
  const bindingByThreadId = new Map(bot.bindings.map((binding) => [binding.threadId, binding]));
  const hasParentCollaboration = aggregatedBots.collaborationsByThreadKey.has(
    botScopedKey(environmentId, threadId),
  );

  const [collabsExpandedOverride, setCollabsExpandedOverride] = useState<boolean | null>(null);
  const [tasksExpanded, setTasksExpanded] = useState(true);
  const [conversationsExpanded, setConversationsExpanded] = useState(false);
  const [workspaceExpanded, setWorkspaceExpanded] = useState(false);
  const scheduledTasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const botScheduledTasks = (scheduledTasksQuery.data?.tasks ?? []).filter(
    (task) => task.projectId === bot.profile.workspaceProjectId,
  );
  const enabledScheduledTasksCount = botScheduledTasks.filter((task) => task.enabled).length;
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [visibleCollabCount, setVisibleCollabCount] = useState(INITIAL_VISIBLE_TASKS);
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_TASKS);

  // Synchronize the active route when /new (e.g. from Feishu) rotates this bot's main thread.
  const prevBoundRef = useRef<{
    readonly botId: ScopedBotProfile["profile"]["id"];
    readonly threadId: ThreadId | null;
  }>({
    botId: bot.profile.id,
    threadId: activeDirectBinding?.threadId ?? null,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-follows server-driven /new thread rotation when viewing the bot's active main conversation
  useEffect(() => {
    const nextBoundThreadId = activeDirectBinding?.threadId ?? null;
    const prev = prevBoundRef.current;
    prevBoundRef.current = { botId: bot.profile.id, threadId: nextBoundThreadId };
    if (
      prev.botId === bot.profile.id &&
      prev.threadId !== null &&
      nextBoundThreadId !== null &&
      prev.threadId !== nextBoundThreadId &&
      threadId === prev.threadId
    ) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, nextBoundThreadId)),
      });
    }
  }, [activeDirectBinding?.threadId, bot.profile.id, environmentId, navigate, threadId]);

  const projects = useProjects();
  const visibleShells = useVisibleThreadShells();
  const providersByEnv = useEnvironmentProviders();
  const { environments } = useEnvironments();
  const envLabelById = new Map<EnvironmentId, string>(
    environments.map((env) => [env.environmentId, env.label] as const),
  );

  const projectTitleByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title] as const),
  );
  const shellByKey = new Map(
    visibleShells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell] as const),
  );

  const localProviders = providersByEnv.get(environmentId) ?? [];
  const botSelection = bot.profile.defaultModelSelection;
  const botProvider = localProviders.find((entry) => entry.instanceId === botSelection.instanceId);
  const botModelEntry = botProvider?.models.find((entry) => entry.slug === botSelection.model);
  const botModelName = getDisplayModelName(
    botModelEntry
      ? { slug: botModelEntry.slug, name: botModelEntry.name }
      : { slug: botSelection.model, name: botSelection.model },
  );
  const activeEffort = botSelection.options?.find(
    (option) =>
      typeof option.value === "string" &&
      (option.id === "reasoningEffort" || option.id === "effort" || option.id === "thought_level"),
  )?.value;
  const modelLabel =
    typeof activeEffort === "string" && activeEffort.length > 0
      ? `${botModelName} · ${activeEffort}`
      : botModelName;

  const connectedChannels = bot.channels.filter(
    (entry) => entry.status?.state === "connected",
  ).length;
  const totalChannels = bot.channels.length;

  const collaborations = bot.collaborations;
  const tasks = bot.codingTasks;
  const missingLocalThreadIds = [
    ...tasks
      .filter((task) => {
        const targetEnv = task.targetEnvironmentId ?? environmentId;
        return targetEnv === environmentId && !shellByKey.has(`${targetEnv}:${task.childThreadId}`);
      })
      .map((task) => task.childThreadId),
    ...collaborations
      .filter(
        (collab) =>
          collab.targetEnvironmentId === environmentId &&
          !shellByKey.has(`${collab.targetEnvironmentId}:${collab.childThreadId}`),
      )
      .map((collab) => collab.childThreadId),
  ];

  const threadTitlesQuery = useEnvironmentQuery(
    missingLocalThreadIds.length === 0
      ? null
      : orchestrationEnvironment.threadTitles({
          environmentId,
          input: { threadIds: missingLocalThreadIds },
        }),
  );
  const resolvedTitles = threadTitlesQuery.data ?? {};
  const dispatchedChildIds = new Set([
    ...tasks.map((task) => task.childThreadId),
    ...collaborations.map((collab) => collab.childThreadId),
  ]);

  const resolveEffectiveStatus = (
    status: BotDispatchedThreadSummary["status"],
    targetEnv: EnvironmentId,
    childThreadId: ThreadId,
  ): BotDispatchedThreadSummary["status"] => {
    if (status !== "running") return status;
    const runStatus = shellByKey.get(`${targetEnv}:${childThreadId}`)?.latestRun?.status;
    if (runStatus === "completed") return "completed";
    if (runStatus === "failed") return "failed";
    if (runStatus === "cancelled" || runStatus === "interrupted") return "cancelled";
    return status;
  };

  const collabWaitingCount = collaborations.filter((collab) => {
    const shell = shellByKey.get(`${collab.targetEnvironmentId}:${collab.childThreadId}`);
    return (
      collab.awaitingInput ||
      shell?.hasPendingApprovals === true ||
      shell?.hasPendingUserInput === true
    );
  }).length;
  const collabRunningCount = collaborations.filter(
    (collab) =>
      resolveEffectiveStatus(collab.status, collab.targetEnvironmentId, collab.childThreadId) ===
      "running",
  ).length;
  const collabFailedCount = collaborations.filter(
    (collab) =>
      resolveEffectiveStatus(collab.status, collab.targetEnvironmentId, collab.childThreadId) ===
      "failed",
  ).length;
  const collabsExpanded =
    collabsExpandedOverride ?? (collabRunningCount > 0 || collabWaitingCount > 0);
  const visibleCollaborations = collaborations.slice(0, visibleCollabCount);
  const hiddenCollabCount = collaborations.length - visibleCollaborations.length;

  const waitingApprovalCount = tasks.filter((task) => {
    const targetEnv = task.targetEnvironmentId ?? environmentId;
    const shell = shellByKey.get(`${targetEnv}:${task.childThreadId}`);
    return (
      task.awaitingInput ||
      shell?.hasPendingApprovals === true ||
      shell?.hasPendingUserInput === true
    );
  }).length;
  const runningCount = tasks.filter(
    (task) =>
      resolveEffectiveStatus(
        task.status,
        task.targetEnvironmentId ?? environmentId,
        task.childThreadId,
      ) === "running",
  ).length;
  const failedCount = tasks.filter(
    (task) =>
      resolveEffectiveStatus(
        task.status,
        task.targetEnvironmentId ?? environmentId,
        task.childThreadId,
      ) === "failed",
  ).length;
  const visibleTasks = tasks.slice(0, visibleCount);
  const hiddenCount = tasks.length - visibleTasks.length;

  const rawConversations = visibleShells.filter(
    (shell) =>
      shell.environmentId === environmentId &&
      shell.projectId === bot.profile.workspaceProjectId &&
      shell.deletedAt === null &&
      shell.lineage.parentThreadId === null &&
      !String(shell.id).startsWith("bot-room:") &&
      !String(shell.id).startsWith("bot-collab:") &&
      !dispatchedChildIds.has(shell.id) &&
      (shell.latestRun !== null || shell.id === threadId || bindingByThreadId.has(shell.id)),
  );
  const oldestNativeHome = rawConversations.toSorted(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  )[0];
  const homeThreadId = activeDirectBinding?.threadId ?? oldestNativeHome?.id ?? null;
  const botConversations = rawConversations.toSorted((a, b) => {
    if (a.id === homeThreadId && b.id !== homeThreadId) return -1;
    if (b.id === homeThreadId && a.id !== homeThreadId) return 1;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });

  const handleStartNewConversation = async () => {
    if (creatingConversation) return;
    setCreatingConversation(true);
    const result = await openMainThread({
      environmentId,
      input: { botId: bot.profile.id, forceNew: true },
    });
    setCreatingConversation(false);
    if (result._tag === "Success") {
      useSidebarWorkspaceModeStore.getState().setMode("bot");
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
      });
    }
  };

  const openCollaboration = (
    collab: ScopedBotCollaboration,
    intent: Parameters<typeof openSideThread>[0]["intent"],
  ) => {
    const targetRef = scopeThreadRef(collab.targetEnvironmentId, collab.childThreadId);
    openSideThread({
      threadRef: targetRef,
      panelRef: activeThreadRef,
      intent,
      navigate: (ref) => {
        useSidebarWorkspaceModeStore.getState().setMode("bot");
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
      },
    });
  };

  const openTask = (
    task: BotDispatchedThreadSummary,
    intent: Parameters<typeof openSideThread>[0]["intent"],
  ) => {
    const targetEnv = task.targetEnvironmentId ?? environmentId;
    const targetRef = scopeThreadRef(targetEnv, task.childThreadId);
    openSideThread({
      threadRef: targetRef,
      panelRef: activeThreadRef,
      intent,
      navigate: (ref) => {
        useSidebarWorkspaceModeStore.getState().setMode("code");
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
      },
    });
  };

  return (
    <ThreadDetailsCard
      anchor={anchor}
      contentKey={`bot:${bot.profile.id}:${activeChannelBadge?.binding.id ?? ""}:${collaborations.length}:${collabsExpanded ? 1 : 0}:${tasks.length}:${tasksExpanded ? 1 : 0}:${botConversations.length}:${conversationsExpanded ? 1 : 0}:${workspaceExpanded ? 1 : 0}`}
      handle={handle}
      threadRef={activeThreadRef}
    >
      {() => (
        <>
          {hasParentCollaboration ? (
            <BotParentThreadSection
              environmentId={environmentId}
              separated={false}
              threadId={threadId}
            />
          ) : null}

          <ThreadDetailsSection
            headingId="bot-details-config-heading"
            separated={hasParentCollaboration}
            showHeading={false}
            title={gt`Bot configuration`}
          >
            <Tooltip>
              <TooltipTrigger
                delay={250}
                render={
                  <ThreadDetailsControl
                    aria-label={gt`Configure bot`}
                    onClick={() => void navigate({ to: "/settings/bots" })}
                  />
                }
              >
                {botProvider ? (
                  <ProviderInstanceIcon
                    className={THREAD_DETAILS_PANEL_ICON_CLASS}
                    displayName={botProvider.displayName ?? botProvider.instanceId}
                    driverKind={botProvider.driver}
                  />
                ) : (
                  <BotIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                )}
                <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                  {modelLabel}
                </span>
                <SettingsIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
              </TooltipTrigger>
              <ThreadHoverCardPopup>
                <span className="block font-medium">{modelLabel}</span>
                <span className="block text-muted-foreground">
                  <T>Configure bot model, thinking effort &amp; dispatch policy</T>
                </span>
              </ThreadHoverCardPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                delay={250}
                render={
                  <ThreadDetailsControl
                    aria-label={gt`Manage bot channels`}
                    onClick={() =>
                      void navigate({
                        to: "/settings/bots",
                        hash: "bots-channels",
                      })
                    }
                  />
                }
              >
                <RadioIcon
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0",
                    connectedChannels > 0 ? "text-success" : "text-muted-foreground",
                  )}
                />
                <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                  {totalChannels === 0 ? (
                    <T>App only</T>
                  ) : (
                    <T>
                      <Var>{connectedChannels}</Var>/<Var>{totalChannels}</Var> online
                    </T>
                  )}
                </span>
                <span className="shrink-0 text-2xs font-normal text-muted-foreground">
                  {compactRuntimeModeLabel(gt, bot.profile.maxRuntimeMode)}
                </span>
              </TooltipTrigger>
              <ThreadHoverCardPopup>
                <span className="block font-medium">
                  {totalChannels === 0 ? (
                    <T>App only</T>
                  ) : (
                    <T>
                      <Var>{connectedChannels}</Var>/<Var>{totalChannels}</Var> channels connected
                    </T>
                  )}
                </span>
                <span className="block text-muted-foreground">
                  <T>Manage channel plugins or permissions in Bot settings</T>
                </span>
              </ThreadHoverCardPopup>
            </Tooltip>

            {activeChannelBadge ? (
              <div
                className={cn(
                  "flex h-8 items-center gap-2 text-sm text-foreground",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                )}
              >
                <ArrowLeftRightIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                  <T>
                    Mirror to <Var>{activeChannelBadge.channelName}</Var>
                  </T>
                </span>
                <Switch
                  aria-label={gt`Mirror replies to ${{ channel: activeChannelBadge.channelName }}`}
                  checked={activeChannelBadge.binding.mirrorClientTurns}
                  onCheckedChange={(checked) =>
                    void setMirroring({
                      environmentId,
                      input: {
                        bindingId: activeChannelBadge.binding.id,
                        mirrorClientTurns: checked,
                      },
                    })
                  }
                />
                <Tooltip>
                  <TooltipTrigger
                    delay={250}
                    render={
                      <Button
                        aria-label={gt`Unbind ${{ channel: activeChannelBadge.channelName }}`}
                        onClick={() =>
                          void unbindSession({
                            environmentId,
                            input: { bindingId: activeChannelBadge.binding.id },
                          })
                        }
                        size="icon-xs"
                        variant="ghost"
                      />
                    }
                  >
                    <Link2OffIcon className="size-3.5 text-muted-foreground" />
                  </TooltipTrigger>
                  <ThreadHoverCardPopup>
                    <span className="block font-medium">
                      <T>Unbind channel from this chat</T>
                    </span>
                    <span className="block text-muted-foreground">
                      <T>The next message from IM will rebind cleanly</T>
                    </span>
                  </ThreadHoverCardPopup>
                </Tooltip>
              </div>
            ) : null}
          </ThreadDetailsSection>

          {collaborations.length > 0 ? (
            <ThreadDetailsSection
              data-bot-collaborations-panel=""
              headingId="bot-details-collaborations-heading"
              showHeading={false}
              title={gt`Collaborations`}
            >
              <ThreadDetailsControl
                aria-expanded={collabsExpanded}
                onClick={() => setCollabsExpandedOverride(!collabsExpanded)}
              >
                <ArrowLeftRightIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                  <T>Collaborations</T>
                </span>
                {collabWaitingCount > 0 ? (
                  <SectionHeaderStatus>
                    <span className="text-warning-foreground">
                      <T>
                        <Var>{collabWaitingCount}</Var> waiting
                      </T>
                    </span>
                  </SectionHeaderStatus>
                ) : collabRunningCount > 0 ? (
                  <SectionHeaderStatus>
                    <T>
                      <Var>{collabRunningCount}</Var> running
                    </T>
                  </SectionHeaderStatus>
                ) : collabFailedCount > 0 ? (
                  <SectionHeaderStatus>
                    <T>
                      <Var>{collabFailedCount}</Var> failed
                    </T>
                  </SectionHeaderStatus>
                ) : (
                  <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                    {collaborations.length}
                  </span>
                )}
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                    "transition-transform",
                    !collabsExpanded && "-rotate-90",
                  )}
                />
              </ThreadDetailsControl>

              {collabsExpanded ? (
                <>
                  <ul
                    aria-label={gt`Collaborations`}
                    className="m-0 max-h-[15rem] list-none overflow-y-auto p-0"
                  >
                    {visibleCollaborations.map((collab) => {
                      const shell = shellByKey.get(
                        `${collab.targetEnvironmentId}:${collab.childThreadId}`,
                      );
                      const effectiveStatus = resolveEffectiveStatus(
                        collab.status,
                        collab.targetEnvironmentId,
                        collab.childThreadId,
                      );
                      return (
                        <BotCollaborationRow
                          activeThreadRef={activeThreadRef}
                          collab={collab}
                          effectiveStatus={effectiveStatus}
                          envLabelById={envLabelById}
                          environmentId={environmentId}
                          key={`${collab.direction}:${collab.targetEnvironmentId}:${collab.childThreadId}`}
                          onOpenLocalCollab={openCollaboration}
                          resolvedTitle={resolvedTitles[collab.childThreadId]}
                          shell={shell}
                        />
                      );
                    })}
                  </ul>
                  {hiddenCollabCount > 0 ? (
                    <button
                      className={`flex h-8 w-full cursor-pointer items-center rounded-lg ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} text-sm font-medium text-muted-foreground/70 hover:bg-black/[0.055] hover:text-foreground/80 dark:hover:bg-white/[0.075]`}
                      onClick={() => setVisibleCollabCount((count) => count + PAGE_INCREMENT)}
                      type="button"
                    >
                      <PlusIcon aria-hidden className="size-4 shrink-0" />
                      <T>
                        Show <Var>{Math.min(hiddenCollabCount, PAGE_INCREMENT)}</Var> more
                      </T>
                    </button>
                  ) : null}
                </>
              ) : null}
            </ThreadDetailsSection>
          ) : null}

          {tasks.length > 0 ? (
            <ThreadDetailsSection
              data-thread-relationships-panel=""
              headingId="bot-details-dispatched-heading"
              showHeading={false}
              title={gt`Dispatched tasks`}
            >
              <ThreadDetailsControl
                aria-expanded={tasksExpanded}
                onClick={() => setTasksExpanded((prev) => !prev)}
              >
                <BotIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                  <T>Dispatched tasks</T>
                </span>
                {waitingApprovalCount > 0 ? (
                  <SectionHeaderStatus>
                    <span className="text-warning-foreground">
                      <T>
                        <Var>{waitingApprovalCount}</Var> waiting
                      </T>
                    </span>
                  </SectionHeaderStatus>
                ) : runningCount > 0 ? (
                  <SectionHeaderStatus>
                    <T>
                      <Var>{runningCount}</Var> running
                    </T>
                  </SectionHeaderStatus>
                ) : failedCount > 0 ? (
                  <SectionHeaderStatus>
                    <T>
                      <Var>{failedCount}</Var> failed
                    </T>
                  </SectionHeaderStatus>
                ) : (
                  <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                    {tasks.length}
                  </span>
                )}
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                    "transition-transform",
                    !tasksExpanded && "-rotate-90",
                  )}
                />
              </ThreadDetailsControl>

              {tasksExpanded ? (
                <>
                  <ul
                    aria-label={gt`Dispatched tasks`}
                    className="m-0 max-h-[15rem] list-none overflow-y-auto p-0"
                  >
                    {visibleTasks.map((task) => {
                      const targetEnv = task.targetEnvironmentId ?? environmentId;
                      const shell = shellByKey.get(`${targetEnv}:${task.childThreadId}`);
                      const effectiveStatus = resolveEffectiveStatus(
                        task.status,
                        targetEnv,
                        task.childThreadId,
                      );
                      const envProviders = providersByEnv.get(targetEnv) ?? [];
                      const provider = shell
                        ? envProviders.find(
                            (entry) => entry.instanceId === shell.modelSelection.instanceId,
                          )
                        : undefined;

                      return (
                        <BotDispatchedTaskRow
                          activeThreadRef={activeThreadRef}
                          effectiveStatus={effectiveStatus}
                          envLabelById={envLabelById}
                          environmentId={environmentId}
                          key={task.childThreadId}
                          onOpenLocalTask={openTask}
                          projectTitle={projectTitleByKey.get(
                            `${targetEnv}:${task.targetProjectId}`,
                          )}
                          provider={provider}
                          resolvedTitle={resolvedTitles[task.childThreadId]}
                          shell={shell}
                          task={task}
                        />
                      );
                    })}
                  </ul>
                  {hiddenCount > 0 ? (
                    <button
                      className={`flex h-8 w-full cursor-pointer items-center rounded-lg ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} text-sm font-medium text-muted-foreground/70 hover:bg-black/[0.055] hover:text-foreground/80 dark:hover:bg-white/[0.075]`}
                      onClick={() => setVisibleCount((count) => count + PAGE_INCREMENT)}
                      type="button"
                    >
                      <PlusIcon aria-hidden className="size-4 shrink-0" />
                      <T>
                        Show <Var>{Math.min(hiddenCount, PAGE_INCREMENT)}</Var> more
                      </T>
                    </button>
                  ) : null}
                </>
              ) : null}
            </ThreadDetailsSection>
          ) : null}

          <ThreadDetailsSection
            headingId="bot-details-conversations-heading"
            showHeading={false}
            title={gt`Conversations`}
          >
            <ThreadDetailsControl
              aria-expanded={conversationsExpanded}
              onClick={() => setConversationsExpanded((prev) => !prev)}
            >
              <MessageSquareIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                <T>Conversations</T>
              </span>
              {botConversations.length > 0 ? (
                <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                  {botConversations.length}
                </span>
              ) : null}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                  "transition-transform",
                  !conversationsExpanded && "-rotate-90",
                )}
              />
            </ThreadDetailsControl>

            {conversationsExpanded ? (
              <>
                <ul
                  aria-label={gt`Bot conversations`}
                  className="m-0 max-h-[13rem] list-none overflow-y-auto p-0"
                >
                  {botConversations.map((conv) => {
                    const isCurrent = conv.id === threadId;
                    const convBinding = bindingByThreadId.get(conv.id);
                    const isHome = conv.id === homeThreadId;
                    const relTime = formatRelativeTime(conv.updatedAt, undefined, messages)?.value;
                    const label =
                      conv.title.trim().length > 0 && conv.title !== bot.profile.name
                        ? conv.title
                        : conv.latestRun !== null
                          ? bot.profile.name
                          : gt`New topic`;
                    return (
                      <li key={conv.id}>
                        <ThreadDetailsControl
                          aria-current={isCurrent ? "page" : undefined}
                          onClick={() => {
                            if (isCurrent) return;
                            useSidebarWorkspaceModeStore.getState().setMode("bot");
                            void navigate({
                              to: "/$environmentId/$threadId",
                              params: buildThreadRouteParams(
                                scopeThreadRef(environmentId, conv.id),
                              ),
                            });
                          }}
                        >
                          {isCurrent ? (
                            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                          ) : (
                            <MessageSquareIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground/75"
                            />
                          )}
                          <span
                            className={cn(
                              THREAD_DETAILS_PANEL_LABEL_CLASS,
                              "min-w-0 flex-1 truncate",
                              isCurrent && "font-medium",
                            )}
                          >
                            {label}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 text-2xs font-normal text-muted-foreground tabular-nums">
                            {convBinding ? (
                              <>
                                <span
                                  aria-label={gt`Synced with IM channel`}
                                  className="size-1.5 rounded-full bg-success"
                                />
                                <span>
                                  {convBinding.chatKind === "group" ? gt`Group` : gt`Home`}
                                </span>
                              </>
                            ) : isHome ? (
                              <span className="font-medium text-foreground/70">{gt`Home`}</span>
                            ) : null}
                            {relTime ?? ""}
                          </span>
                        </ThreadDetailsControl>
                      </li>
                    );
                  })}
                </ul>
                <Tooltip>
                  <TooltipTrigger
                    delay={250}
                    render={
                      <ThreadDetailsControl
                        disabled={creatingConversation}
                        onClick={() => void handleStartNewConversation()}
                      />
                    }
                  >
                    <PlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span
                      className={cn(
                        THREAD_DETAILS_PANEL_LABEL_CLASS,
                        "min-w-0 flex-1 truncate text-muted-foreground",
                      )}
                    >
                      <T>New topic</T>
                    </span>
                  </TooltipTrigger>
                  <ThreadHoverCardPopup>
                    <span className="block font-medium">
                      <T>Start a side chat</T>
                    </span>
                    <span className="block text-muted-foreground">
                      <T>Shares this bot&apos;s memory without changing IM Home Chat</T>
                    </span>
                  </ThreadHoverCardPopup>
                </Tooltip>
              </>
            ) : null}
          </ThreadDetailsSection>

          <ThreadDetailsSection
            headingId="bot-details-workspace-heading"
            showHeading={false}
            title={gt`Workspace files`}
          >
            <ThreadDetailsControl
              aria-expanded={workspaceExpanded}
              onClick={() => setWorkspaceExpanded((prev) => !prev)}
            >
              <FileTextIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                <T>Workspace files</T>
              </span>
              <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                {BOT_WORKSPACE_FILES.length}
              </span>
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                  "transition-transform",
                  !workspaceExpanded && "-rotate-90",
                )}
              />
            </ThreadDetailsControl>

            {workspaceExpanded ? (
              <ul aria-label={gt`Workspace files`} className="m-0 list-none p-0">
                {BOT_WORKSPACE_FILES.map((fileName) => (
                  <li key={fileName}>
                    <ThreadDetailsControl
                      onClick={() => {
                        useRightPanelStore.getState().openFile(activeThreadRef, fileName);
                      }}
                    >
                      <FileTextIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground/80"
                      />
                      <span
                        className={cn(
                          THREAD_DETAILS_PANEL_LABEL_CLASS,
                          "min-w-0 flex-1 truncate font-mono text-xs",
                        )}
                      >
                        {fileName}
                      </span>
                    </ThreadDetailsControl>
                  </li>
                ))}
              </ul>
            ) : null}
          </ThreadDetailsSection>

          <ThreadDetailsSection
            headingId="bot-details-schedules-heading"
            showHeading={false}
            title={gt`Schedules`}
          >
            <ThreadDetailsControl
              onClick={() => {
                void navigate({ to: "/settings/scheduled-tasks" });
              }}
            >
              <CalendarClockIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                <T>Schedules</T>
              </span>
              <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                {botScheduledTasks.length === 0 ? (
                  <T>Manage</T>
                ) : (
                  <T>
                    <Var>{enabledScheduledTasksCount}</Var>/<Var>{botScheduledTasks.length}</Var>{" "}
                    active
                  </T>
                )}
              </span>
            </ThreadDetailsControl>
          </ThreadDetailsSection>
        </>
      )}
    </ThreadDetailsCard>
  );
}
