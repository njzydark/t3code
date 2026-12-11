import { useAtomValue } from "@effect/atom-react";
import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  botScopedKey,
  mergeBotWorkspaceFileList,
  type ScopedBotCollaboration,
  type ScopedBotProfile,
} from "@t3tools/client-runtime/state/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  resolveEnvironmentMachineKind,
  type BotDispatchedThreadSummary,
  type BotWorkspaceFile,
  type EnvironmentId,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowLeftRightIcon,
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  FileTextIcon,
  Link2OffIcon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  RadioIcon,
  RefreshCwIcon,
  SettingsIcon,
  ShieldAlertIcon,
  XIcon,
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
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsMachineLoad } from "../chat/ThreadDetailsMachineLoad";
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
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { Button } from "../ui/button";
import { SectionHeaderStatus } from "../ui/collapsible-section-header";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { BotAvatar } from "./BotAvatar";
import { BotParentThreadSection } from "./BotParentThreadSection";
import { BotEditorDialog } from "./BotProfileDialog";
import { BotWorkspaceFileDialog } from "./BotWorkspaceFileDialog";

const INITIAL_VISIBLE_TASKS = 6;
const PAGE_INCREMENT = 12;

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

function isConversationRunActive(status: string | undefined): boolean {
  return (
    status === "queued" ||
    status === "preparing" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

function BotSectionStatusBadge({
  waitingCount,
  runningCount,
  failedCount,
  totalCount,
}: {
  readonly waitingCount: number;
  readonly runningCount: number;
  readonly failedCount: number;
  readonly totalCount: number;
}) {
  if (waitingCount > 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium tabular-nums text-warning-foreground">
        <span
          aria-hidden="true"
          className="size-1.5 rounded-full bg-warning motion-safe:animate-status-pulse"
        />
        {waitingCount}
      </span>
    );
  }
  if (runningCount > 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium tabular-nums text-info">
        <span
          aria-hidden="true"
          className="size-1.5 rounded-full bg-info motion-safe:animate-status-pulse"
        />
        {runningCount}
      </span>
    );
  }
  if (failedCount > 0) {
    return (
      <SectionHeaderStatus>
        <T>
          <Var>{failedCount}</Var> failed
        </T>
      </SectionHeaderStatus>
    );
  }
  if (totalCount > 0) {
    return (
      <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
        {totalCount}
      </span>
    );
  }
  return null;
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
            <span className="inline-flex size-4 shrink-0 items-center justify-center overflow-visible [&_svg]:size-full">
              <BotAvatar
                avatar={counterpartyAvatar}
                className="shrink-0"
                size={16}
                state={isRunning ? "working" : effectiveStatus === "failed" ? "error" : "idle"}
              />
            </span>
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
  const listWorkspaceFiles = useAtomCommand(botClients.listWorkspaceFiles, {
    reportFailure: false,
  });
  const setScheduledTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const runScheduledTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    reportFailure: false,
  });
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
  const [schedulesExpanded, setSchedulesExpanded] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<ReadonlyArray<BotWorkspaceFile>>([]);
  const [workspaceFilesLoading, setWorkspaceFilesLoading] = useState(false);
  const [workspaceFilesError, setWorkspaceFilesError] = useState<string | null>(null);
  const [activeWorkspaceFile, setActiveWorkspaceFile] = useState<string | null>(null);
  const [runningScheduleId, setRunningScheduleId] = useState<string | null>(null);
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

  const refreshWorkspaceFiles = async () => {
    setWorkspaceFilesLoading(true);
    setWorkspaceFilesError(null);
    const res = await listWorkspaceFiles({ environmentId, input: { botId: bot.profile.id } });
    setWorkspaceFilesLoading(false);
    if (res._tag === "Success") {
      setWorkspaceFiles(res.value.files);
    } else {
      setWorkspaceFilesError(errorDisplayMessage(squashAtomCommandFailure(res), messages));
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads workspace core and topic files when Workspace files is expanded
  useEffect(() => {
    if (!workspaceExpanded) return;
    let active = true;
    void listWorkspaceFiles({ environmentId, input: { botId: bot.profile.id } }).then((res) => {
      if (!active) return;
      setWorkspaceFilesLoading(false);
      if (res._tag === "Success") {
        setWorkspaceFiles(res.value.files);
        setWorkspaceFilesError(null);
      } else {
        setWorkspaceFilesError(errorDisplayMessage(squashAtomCommandFailure(res), messages));
      }
    });
    return () => {
      active = false;
    };
  }, [bot.profile.id, environmentId, listWorkspaceFiles, messages, workspaceExpanded]);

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
  const hostEnvironment = environments.find((env) => env.environmentId === environmentId) ?? null;
  const hostMachineKind = resolveEnvironmentMachineKind(hostEnvironment?.serverConfig ?? null);
  const hostMachineLabel = hostEnvironment?.label ?? gt`This machine`;
  const defaultDispatchEnvId = bot.profile.dispatchPolicy.defaultEnvironmentId;
  const defaultDispatchEnvLabel =
    defaultDispatchEnvId && defaultDispatchEnvId !== environmentId
      ? (envLabelById.get(defaultDispatchEnvId) ?? String(defaultDispatchEnvId))
      : null;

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
  const conversationsWaitingCount = botConversations.filter(
    (conv) => conv.hasPendingApprovals || conv.hasPendingUserInput,
  ).length;
  const conversationsRunningCount = botConversations.filter(
    (conv) =>
      !conv.hasPendingApprovals &&
      !conv.hasPendingUserInput &&
      isConversationRunActive(conv.latestRun?.status),
  ).length;
  const conversationsFailedCount = botConversations.filter(
    (conv) => conv.latestRun?.status === "failed",
  ).length;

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

  const totalAttentionCount = waitingApprovalCount + collabWaitingCount + conversationsWaitingCount;
  const totalRunningCount = runningCount + collabRunningCount + conversationsRunningCount;
  const firstAttentionTask = tasks.find((task) => {
    const targetEnv = task.targetEnvironmentId ?? environmentId;
    const shell = shellByKey.get(`${targetEnv}:${task.childThreadId}`);
    return (
      task.awaitingInput ||
      shell?.hasPendingApprovals === true ||
      shell?.hasPendingUserInput === true
    );
  });
  const firstAttentionCollab = collaborations.find((collab) => {
    const shell = shellByKey.get(`${collab.targetEnvironmentId}:${collab.childThreadId}`);
    return (
      collab.awaitingInput ||
      shell?.hasPendingApprovals === true ||
      shell?.hasPendingUserInput === true
    );
  });
  const firstAttentionConv = botConversations.find(
    (conv) => conv.id !== threadId && (conv.hasPendingApprovals || conv.hasPendingUserInput),
  );
  const activeThreadShell = shellByKey.get(`${environmentId}:${threadId}`);
  const botAvatarState: BotAvatarVisualState = !bot.profile.enabled
    ? "sleep"
    : totalAttentionCount > 0 || bot.pendingPairings.length > 0 || bot.pendingEscalations.length > 0
      ? "alert"
      : conversationsRunningCount > 0
        ? "thinking"
        : runningCount > 0 || collabRunningCount > 0
          ? "working"
          : activeThreadShell?.latestRun?.status === "failed"
            ? "error"
            : "idle";
  const allWorkspaceFiles = mergeBotWorkspaceFileList(workspaceFiles);

  const handleRunScheduleNow = async (
    taskId: (typeof botScheduledTasks)[number]["id"],
    title: string,
  ) => {
    if (runningScheduleId !== null) return;
    setRunningScheduleId(taskId);
    const result = await runScheduledTaskNow({ environmentId, input: { id: taskId } });
    setRunningScheduleId(null);
    if (result._tag === "Success") {
      toastManager.add(
        stackedThreadToast({
          title: gt`Started "${{ title }}"`,
          type: "success",
        }),
      );
    }
  };

  const handleCloseDetailsPanel = () => {
    const rightPanel = useRightPanelStore.getState();
    rightPanel.setThreadPanelOpen(activeThreadRef, "inline", false);
    rightPanel.setThreadPanelOpen(activeThreadRef, "popover", false);
  };
  const statusDotClass =
    botAvatarState === "alert"
      ? "bg-warning"
      : botAvatarState === "error"
        ? "bg-destructive"
        : botAvatarState === "thinking" || botAvatarState === "working"
          ? "bg-info"
          : botAvatarState === "sleep"
            ? "bg-muted-foreground/50"
            : "bg-success";
  const statusSummaryLabel = !bot.profile.enabled
    ? gt`Paused`
    : totalAttentionCount > 0
      ? gt`Needs attention`
      : totalRunningCount > 0
        ? gt`${{ count: totalRunningCount }} running`
        : botAvatarState === "error"
          ? gt`Failed`
          : gt`Ready`;

  return (
    <>
      <ThreadDetailsCard
        anchor={anchor}
        contentKey={`bot:${bot.profile.id}:${hostMachineLabel}:${activeChannelBadge?.binding.id ?? ""}:${collaborations.length}:${collabsExpanded ? 1 : 0}:${tasks.length}:${tasksExpanded ? 1 : 0}:${botConversations.length}:${conversationsRunningCount}:${conversationsWaitingCount}:${conversationsExpanded ? 1 : 0}:${workspaceExpanded ? 1 : 0}:${allWorkspaceFiles.length}:${workspaceFilesError ? 1 : 0}:${schedulesExpanded ? 1 : 0}:${botScheduledTasks.length}`}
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
              title={bot.profile.name}
            >
              <div
                className={cn(
                  "flex items-start py-2.5",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                  "gap-3",
                )}
              >
                <div className="mt-0.5 flex size-11 shrink-0 items-center justify-center overflow-visible">
                  <BotAvatar
                    avatar={bot.profile.avatar}
                    className="shrink-0"
                    interactive
                    size={44}
                    state={botAvatarState}
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold tracking-tight text-foreground">
                        {bot.profile.name}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
                        <span
                          aria-hidden="true"
                          className={cn("size-1.5 shrink-0 rounded-full", statusDotClass)}
                        />
                        <span className="truncate">{statusSummaryLabel}</span>
                      </div>
                    </div>
                    <div className="-mr-1 -mt-0.5 flex shrink-0 items-center gap-0.5">
                      <Tooltip>
                        <TooltipTrigger
                          delay={250}
                          render={
                            <Button
                              aria-label={gt`Edit bot`}
                              onClick={() => setEditProfileOpen(true)}
                              size="icon-xs"
                              variant="ghost"
                            />
                          }
                        >
                          <SettingsIcon className="size-3.5 text-muted-foreground" />
                        </TooltipTrigger>
                        <ThreadHoverCardPopup>
                          <span className="block font-medium">
                            <T>Edit bot</T>
                          </span>
                          <span className="block text-muted-foreground">
                            <T>Update model, role instructions, or dispatch policy</T>
                          </span>
                        </ThreadHoverCardPopup>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger
                          delay={250}
                          render={
                            <Button
                              aria-label={gt`Close`}
                              onClick={handleCloseDetailsPanel}
                              size="icon-xs"
                              variant="ghost"
                            />
                          }
                        >
                          <XIcon className="size-3.5 text-muted-foreground" />
                        </TooltipTrigger>
                        <ThreadHoverCardPopup>
                          <span className="block font-medium">
                            <T>Close</T>
                          </span>
                        </ThreadHoverCardPopup>
                      </Tooltip>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <span className="inline-flex max-w-full items-center truncate rounded-full border border-border/70 bg-muted/55 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                      {modelLabel}
                    </span>
                    <span className="inline-flex shrink-0 items-center rounded-full border border-border/70 bg-muted/55 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                      {compactRuntimeModeLabel(gt, bot.profile.maxRuntimeMode)}
                    </span>
                  </div>
                </div>
              </div>

              {totalAttentionCount > 0 &&
              (firstAttentionTask || firstAttentionCollab || firstAttentionConv) ? (
                <ThreadDetailsControl
                  onClick={() => {
                    if (firstAttentionTask) {
                      openTask(firstAttentionTask, "panel");
                    } else if (firstAttentionCollab) {
                      openCollaboration(firstAttentionCollab, "panel");
                    } else if (firstAttentionConv) {
                      useSidebarWorkspaceModeStore.getState().setMode("bot");
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(
                          scopeThreadRef(environmentId, firstAttentionConv.id),
                        ),
                      });
                    }
                  }}
                >
                  <ShieldAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />
                  <span
                    className={cn(
                      THREAD_DETAILS_PANEL_LABEL_CLASS,
                      "min-w-0 flex-1 truncate font-medium text-warning-foreground",
                    )}
                  >
                    <T>
                      <Var>{totalAttentionCount}</Var> task waiting for input
                    </T>
                  </span>
                  <span className="shrink-0 text-2xs text-warning-foreground/80">
                    <T>Review</T>
                  </span>
                </ThreadDetailsControl>
              ) : null}

              <Tooltip>
                <TooltipTrigger
                  delay={250}
                  render={
                    <span
                      className={cn(
                        "inline-flex min-w-0 max-w-full items-center gap-2 text-sm text-foreground/85",
                        THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
                      )}
                    />
                  }
                >
                  <EnvironmentMachineIcon
                    aria-hidden
                    className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "-mx-px size-4.5")}
                    kind={hostMachineKind}
                  />
                  <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
                    {hostMachineLabel}
                  </span>
                  {defaultDispatchEnvLabel ? (
                    <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
                      → {defaultDispatchEnvLabel}
                    </span>
                  ) : null}
                </TooltipTrigger>
                <ThreadHoverCardPopup>
                  <span className="block font-medium">{hostMachineLabel}</span>
                  <span className="block text-muted-foreground">
                    {defaultDispatchEnvLabel ? (
                      <T>
                        Host machine · Dispatches coding tasks to{" "}
                        <Var>{defaultDispatchEnvLabel}</Var>
                      </T>
                    ) : (
                      <T>Host machine running this bot&apos;s workspace</T>
                    )}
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
                  <SettingsIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground/75"
                  />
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
                  <BotSectionStatusBadge
                    failedCount={collabFailedCount}
                    runningCount={collabRunningCount}
                    totalCount={collaborations.length}
                    waitingCount={collabWaitingCount}
                  />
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
                  <BotSectionStatusBadge
                    failedCount={failedCount}
                    runningCount={runningCount}
                    totalCount={tasks.length}
                    waitingCount={waitingApprovalCount}
                  />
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
                <BotSectionStatusBadge
                  failedCount={conversationsFailedCount}
                  runningCount={conversationsRunningCount}
                  totalCount={botConversations.length}
                  waitingCount={conversationsWaitingCount}
                />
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
                      const relTime = formatRelativeTime(
                        conv.updatedAt,
                        undefined,
                        messages,
                      )?.value;
                      const convWaiting = conv.hasPendingApprovals || conv.hasPendingUserInput;
                      const convRunning =
                        !convWaiting && isConversationRunActive(conv.latestRun?.status);
                      const convFailed =
                        !convWaiting && !convRunning && conv.latestRun?.status === "failed";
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
                            <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
                              {isCurrent ? (
                                <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                              ) : (
                                <MessageSquareIcon
                                  aria-hidden
                                  className="size-3.5 shrink-0 text-muted-foreground/75"
                                />
                              )}
                              {convWaiting || convRunning || convFailed ? (
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "absolute -right-0.5 -bottom-0.5 size-2 rounded-full border-2 border-card",
                                    convWaiting
                                      ? "bg-warning motion-safe:animate-status-pulse"
                                      : convRunning
                                        ? "bg-info motion-safe:animate-status-pulse"
                                        : "bg-destructive",
                                  )}
                                />
                              ) : null}
                            </span>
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
                  {allWorkspaceFiles.length}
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
                <div className="space-y-1">
                  {workspaceFilesError ? (
                    <div
                      className={cn(
                        "flex items-center gap-2 rounded-lg bg-destructive/8 py-1.5 text-2xs text-destructive-foreground",
                        THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                      )}
                    >
                      <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{workspaceFilesError}</span>
                      <Button
                        aria-label={gt`Retry loading workspace files`}
                        onClick={() => void refreshWorkspaceFiles()}
                        size="icon-xs"
                        variant="ghost"
                      >
                        <RefreshCwIcon className="size-3" />
                      </Button>
                    </div>
                  ) : null}
                  <ul
                    aria-label={gt`Workspace files`}
                    className="m-0 max-h-[12rem] list-none overflow-y-auto p-0"
                  >
                    {allWorkspaceFiles.map((fileEntry) => (
                      <li key={fileEntry.relativePath}>
                        <ThreadDetailsControl
                          onClick={() => {
                            setActiveWorkspaceFile(fileEntry.relativePath);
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
                            {fileEntry.relativePath}
                          </span>
                          {workspaceFilesLoading && !fileEntry.exists ? (
                            <Spinner className="size-3 shrink-0" />
                          ) : null}
                        </ThreadDetailsControl>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </ThreadDetailsSection>

            <ThreadDetailsSection
              headingId="bot-details-schedules-heading"
              showHeading={false}
              title={gt`Schedules`}
            >
              <ThreadDetailsControl
                aria-expanded={schedulesExpanded}
                onClick={() => {
                  if (botScheduledTasks.length === 0) {
                    void navigate({ to: "/settings/scheduled-tasks" });
                    return;
                  }
                  setSchedulesExpanded((prev) => !prev);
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
                {botScheduledTasks.length > 0 ? (
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                      "transition-transform",
                      !schedulesExpanded && "-rotate-90",
                    )}
                  />
                ) : null}
              </ThreadDetailsControl>

              {schedulesExpanded && botScheduledTasks.length > 0 ? (
                <>
                  <ul
                    aria-label={gt`Bot schedules`}
                    className="m-0 max-h-[12rem] list-none overflow-y-auto p-0"
                  >
                    {botScheduledTasks.map((task) => {
                      const isRunning = runningScheduleId === task.id;
                      return (
                        <li
                          className={cn(
                            "flex h-8 items-center gap-2 text-sm text-foreground",
                            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                          )}
                          key={task.id}
                        >
                          <span
                            className={cn(
                              THREAD_DETAILS_PANEL_LABEL_CLASS,
                              "min-w-0 flex-1 truncate",
                              !task.enabled && "text-muted-foreground",
                            )}
                          >
                            {task.title}
                          </span>
                          <Button
                            aria-label={gt`Run ${{ title: task.title }} now`}
                            disabled={runningScheduleId !== null}
                            onClick={() => void handleRunScheduleNow(task.id, task.title)}
                            size="icon-xs"
                            variant="ghost"
                          >
                            {isRunning ? (
                              <Spinner className="size-3" />
                            ) : (
                              <PlayIcon className="size-3 text-muted-foreground" />
                            )}
                          </Button>
                          <Switch
                            aria-label={gt`Toggle ${{ title: task.title }}`}
                            checked={task.enabled}
                            onCheckedChange={(checked) =>
                              void setScheduledTaskEnabled({
                                environmentId,
                                input: { id: task.id, enabled: checked },
                              })
                            }
                          />
                        </li>
                      );
                    })}
                  </ul>
                  <ThreadDetailsControl
                    onClick={() => {
                      void navigate({ to: "/settings/scheduled-tasks" });
                    }}
                  >
                    <SettingsIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span
                      className={cn(
                        THREAD_DETAILS_PANEL_LABEL_CLASS,
                        "min-w-0 flex-1 truncate text-muted-foreground",
                      )}
                    >
                      <T>Manage schedules</T>
                    </span>
                  </ThreadDetailsControl>
                </>
              ) : null}
            </ThreadDetailsSection>

            <ThreadDetailsMachineLoad environmentId={environmentId} />
          </>
        )}
      </ThreadDetailsCard>

      <Dialog onOpenChange={setEditProfileOpen} open={editProfileOpen}>
        <DialogPopup className="max-w-lg">
          {editProfileOpen ? (
            <BotEditorDialog
              environmentId={environmentId}
              environments={environments}
              onClose={() => setEditProfileOpen(false)}
              profile={bot.profile}
            />
          ) : null}
        </DialogPopup>
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          if (!open) setActiveWorkspaceFile(null);
        }}
        open={activeWorkspaceFile !== null}
      >
        <DialogPopup className="max-w-3xl">
          {activeWorkspaceFile !== null ? (
            <BotWorkspaceFileDialog
              botId={bot.profile.id}
              botName={bot.profile.name}
              environmentId={environmentId}
              onClose={() => setActiveWorkspaceFile(null)}
              onSaved={(savedFile) => {
                setWorkspaceFiles((prev) => {
                  const rest = prev.filter((item) => item.relativePath !== savedFile.relativePath);
                  return [...rest, savedFile];
                });
                void refreshWorkspaceFiles();
              }}
              relativePath={activeWorkspaceFile}
              threadRef={activeThreadRef}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}
