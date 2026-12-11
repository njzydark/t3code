import { useAtomValue } from "@effect/atom-react";
import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  botScopedKey,
  mergeBotWorkspaceFileList,
  type ScopedBotProfile,
} from "@t3tools/client-runtime/state/bots";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { BotWorkspaceFile, EnvironmentId, RuntimeMode, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { botClients } from "../../state/bots";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { BotAvatar } from "./BotAvatar";
import { BotEditorSheet } from "./BotEditorSheet";
import { BotWorkspaceFileSheet } from "./BotWorkspaceFileSheet";

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
}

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

function isRunActive(status: string | undefined): boolean {
  return (
    status === "queued" ||
    status === "preparing" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

function StatusDot({
  tone,
}: {
  readonly tone: "info" | "warning" | "danger" | "success" | "muted";
}) {
  const color =
    tone === "warning"
      ? "#f59e0b"
      : tone === "danger"
        ? "#ef4444"
        : tone === "success"
          ? "#10b981"
          : tone === "muted"
            ? "#94a3b8"
            : "#3b82f6";
  return (
    <View
      style={{
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: color,
      }}
    />
  );
}

export interface BotThreadDetailsSheetProps {
  readonly bot: ScopedBotProfile;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly threadId: ThreadId;
  readonly avatarState: BotAvatarVisualState;
  readonly statusText: string;
  readonly hasThreadCwd: boolean;
  readonly onOpenThread: (targetEnvId: EnvironmentId, targetThreadId: ThreadId) => void;
  readonly onSelectConversation: (targetThreadId: ThreadId) => void;
  readonly onOpenWorkspaceFile?: ((relativePath: string) => void) | undefined;
  readonly onOpenFilesInspector?: (() => void) | undefined;
  readonly onOpenSettings: () => void;
  readonly onClose: () => void;
}

export function BotThreadDetailsSheet({
  bot,
  environmentId,
  environmentLabel,
  threadId,
  avatarState,
  statusText,
  hasThreadCwd,
  onOpenThread,
  onSelectConversation,
  onOpenFilesInspector,
  onOpenSettings,
  onClose,
}: BotThreadDetailsSheetProps) {
  const gt = useGT();
  const m = useMessages();
  const aggregatedBots = useAtomValue(botClients.aggregated);
  const allShells = useAtomValue(environmentThreadShells.liveNavigationThreadShellsAtom);
  const { environments } = useEnvironments();
  const envLabelById = useSavedEnvironmentLabels();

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

  const [sheetOpen, setSheetOpen] = useState(true);
  const [showScrolledTitle, setShowScrolledTitle] = useState(false);
  const pendingAfterCloseRef = useRef<(() => void) | null>(null);
  const [editBotOpen, setEditBotOpen] = useState(false);
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<ReadonlyArray<BotWorkspaceFile>>([]);
  const [workspaceFilesError, setWorkspaceFilesError] = useState<string | null>(null);
  const [activeWorkspaceFile, setActiveWorkspaceFile] = useState<string | null>(null);
  const [runningScheduleId, setRunningScheduleId] = useState<string | null>(null);

  const closeThen = (action?: () => void) => {
    pendingAfterCloseRef.current = action ?? null;
    setSheetOpen(false);
  };

  const handleSheetDismissed = () => {
    const afterClose = pendingAfterCloseRef.current;
    pendingAfterCloseRef.current = null;
    onClose();
    afterClose?.();
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentInset } = event.nativeEvent;
    const scrolledY = contentOffset.y + (contentInset?.top ?? 0);
    const shouldShow = scrolledY > 96;
    if (shouldShow !== showScrolledTitle) {
      setShowScrolledTitle(shouldShow);
    }
  };

  const scheduledTasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const botScheduledTasks = (scheduledTasksQuery.data?.tasks ?? []).filter(
    (task) => task.projectId === bot.profile.workspaceProjectId,
  );

  async function refreshWorkspaceFiles() {
    setWorkspaceFilesError(null);
    const res = await listWorkspaceFiles({ environmentId, input: { botId: bot.profile.id } });
    if (res._tag === "Success") {
      setWorkspaceFiles(res.value.files);
    } else {
      setWorkspaceFilesError(errorDisplayMessage(squashAtomCommandFailure(res), m));
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches workspace core and topic files when the details sheet opens
  useEffect(() => {
    let active = true;
    void listWorkspaceFiles({ environmentId, input: { botId: bot.profile.id } }).then((res) => {
      if (!active) return;
      if (res._tag === "Success") {
        setWorkspaceFiles(res.value.files);
        setWorkspaceFilesError(null);
      } else {
        setWorkspaceFilesError(errorDisplayMessage(squashAtomCommandFailure(res), m));
      }
    });
    return () => {
      active = false;
    };
  }, [bot.profile.id, environmentId, listWorkspaceFiles, m]);

  const shellByKey = new Map<string, EnvironmentThreadShell>(
    allShells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell] as const),
  );
  const activeChannelBadge = aggregatedBots.threadBadges.get(botScopedKey(environmentId, threadId));
  const bindingByThreadId = new Map(bot.bindings.map((binding) => [binding.threadId, binding]));
  const activeDirectBinding =
    bot.bindings.find((binding) => binding.chatKind === "direct") ?? bot.bindings[0] ?? null;
  const dispatchedChildIds = new Set([
    ...bot.codingTasks.map((task) => task.childThreadId),
    ...bot.collaborations.map((collab) => collab.childThreadId),
  ]);

  const rawConversations = allShells.filter(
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
  const oldestNativeHome = [...rawConversations].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  )[0];
  const homeThreadId = activeDirectBinding?.threadId ?? oldestNativeHome?.id ?? null;
  const botConversations = [...rawConversations].sort((a, b) => {
    if (a.id === homeThreadId && b.id !== homeThreadId) return -1;
    if (b.id === homeThreadId && a.id !== homeThreadId) return 1;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });

  const connectedChannels = bot.channels.filter(
    (entry) => entry.status?.state === "connected",
  ).length;
  const hostLabel = environmentLabel ?? envLabelById.get(environmentId) ?? gt`This machine`;
  const defaultDispatchEnvId = bot.profile.dispatchPolicy.defaultEnvironmentId;
  const dispatchTargetLabel =
    defaultDispatchEnvId && defaultDispatchEnvId !== environmentId
      ? (envLabelById.get(defaultDispatchEnvId) ?? String(defaultDispatchEnvId))
      : null;

  const allWorkspaceFiles = mergeBotWorkspaceFileList(workspaceFiles);
  const heroStatusTone: "info" | "warning" | "danger" | "success" | "muted" =
    avatarState === "alert"
      ? "warning"
      : avatarState === "error"
        ? "danger"
        : avatarState === "thinking" || avatarState === "working"
          ? "info"
          : avatarState === "sleep"
            ? "muted"
            : "success";
  const heroStatusLabel =
    statusText.trim().length > 0 && statusText !== bot.profile.defaultModelSelection.model
      ? statusText
      : !bot.profile.enabled
        ? gt`Paused`
        : gt`Ready`;

  async function handleStartNewConversation() {
    if (creatingConversation) return;
    setCreatingConversation(true);
    const res = await openMainThread({
      environmentId,
      input: { botId: bot.profile.id, forceNew: true },
    });
    setCreatingConversation(false);
    if (res._tag === "Success") {
      closeThen(() => onSelectConversation(res.value.threadId));
    }
  }

  return (
    <>
      <Sheet
        headerActions={[
          {
            accessibilityLabel: gt`Edit bot`,
            icon: "gearshape",
            onPress: () => setEditBotOpen(true),
          },
        ]}
        isOpen={sheetOpen}
        onClose={handleSheetDismissed}
        title={showScrolledTitle ? bot.profile.name : ""}
      >
        <SheetScrollView
          className="flex-1"
          contentContainerClassName="gap-5 px-4 pt-2"
          onScroll={handleScroll}
          scrollEventThrottle={16}
        >
          <View className="w-full items-center gap-3 px-2 pt-1 pb-2">
            <View className="items-center justify-center overflow-visible">
              <BotAvatar avatar={bot.profile.avatar} interactive size={74} state={avatarState} />
            </View>
            <View className="w-full items-center gap-1">
              <Text
                className="text-center text-[22px] leading-7 font-t3-bold text-foreground"
                numberOfLines={2}
              >
                {bot.profile.name}
              </Text>
              <View className="flex-row items-center justify-center gap-1.5">
                <StatusDot tone={heroStatusTone} />
                <Text textRole="footnote" className="text-center text-foreground-muted">
                  {heroStatusLabel}
                </Text>
              </View>
            </View>
            <View className="flex-row flex-wrap items-center justify-center gap-1.5">
              <View className="rounded-full border border-border-subtle bg-grouped-card px-2.5 py-1">
                <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                  {bot.profile.defaultModelSelection.model}
                </Text>
              </View>
              <View className="rounded-full border border-border-subtle bg-grouped-card px-2.5 py-1">
                <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                  {compactRuntimeModeLabel(gt, bot.profile.maxRuntimeMode)}
                </Text>
              </View>
            </View>
          </View>

          <ListSection title={gt`Host & channels`}>
            <ListRowLayout
              icon="desktopcomputer"
              label={gt`Host machine`}
              description={
                dispatchTargetLabel
                  ? gt`Dispatches coding tasks to ${{ machine: dispatchTargetLabel }}`
                  : undefined
              }
              detail={hostLabel}
            />
            <Separated>
              <ListRow
                icon="wifi"
                label={gt`Channels`}
                detail={
                  bot.channels.length === 0
                    ? gt`App only`
                    : gt`${{ online: connectedChannels }}/${{ total: bot.channels.length }} online`
                }
                onPress={() => {
                  closeThen(onOpenSettings);
                }}
              />
            </Separated>
            {activeChannelBadge ? (
              <>
                <Separated>
                  <ListToggleRow
                    icon="arrow.left.arrow.right"
                    label={gt`Mirror to ${{ channel: activeChannelBadge.channelName }}`}
                    value={activeChannelBadge.binding.mirrorClientTurns}
                    onValueChange={(checked) =>
                      void setMirroring({
                        environmentId,
                        input: {
                          bindingId: activeChannelBadge.binding.id,
                          mirrorClientTurns: checked,
                        },
                      })
                    }
                  />
                </Separated>
                <Separated>
                  <ListActionRow
                    icon="link"
                    label={gt`Unbind ${{ channel: activeChannelBadge.channelName }}`}
                    onPress={() =>
                      void unbindSession({
                        environmentId,
                        input: { bindingId: activeChannelBadge.binding.id },
                      })
                    }
                  />
                </Separated>
              </>
            ) : null}
          </ListSection>

          {bot.collaborations.length > 0 ? (
            <ListSection title={gt`Collaborations`}>
              {bot.collaborations.slice(0, 8).map((collab, index) => {
                const shell = shellByKey.get(
                  `${collab.targetEnvironmentId}:${collab.childThreadId}`,
                );
                const needsAttention =
                  collab.awaitingInput ||
                  shell?.hasPendingApprovals === true ||
                  shell?.hasPendingUserInput === true;
                const isRunning = !needsAttention && collab.status === "running";
                const isFailed = !needsAttention && !isRunning && collab.status === "failed";
                const peerName =
                  collab.direction === "outbound"
                    ? (collab.targetBotName ?? collab.targetBotId ?? gt`Bot`)
                    : (collab.callerName ?? collab.callerBotId ?? gt`Caller`);
                const row = (
                  <ListRow
                    leading={
                      needsAttention ? (
                        <StatusDot tone="warning" />
                      ) : isRunning ? (
                        <StatusDot tone="info" />
                      ) : isFailed ? (
                        <StatusDot tone="danger" />
                      ) : undefined
                    }
                    label={shell?.title ?? collab.title ?? peerName}
                    description={
                      collab.direction === "outbound" ? `→ ${peerName}` : `← ${peerName}`
                    }
                    detail={
                      needsAttention
                        ? gt`Approval`
                        : isRunning
                          ? gt`Running`
                          : isFailed
                            ? gt`Failed`
                            : undefined
                    }
                    onPress={() => {
                      closeThen(() =>
                        onOpenThread(collab.targetEnvironmentId, collab.childThreadId),
                      );
                    }}
                  />
                );
                return index > 0 ? (
                  <Separated
                    key={`${collab.direction}:${collab.targetEnvironmentId}:${collab.childThreadId}`}
                  >
                    {row}
                  </Separated>
                ) : (
                  <View
                    key={`${collab.direction}:${collab.targetEnvironmentId}:${collab.childThreadId}`}
                  >
                    {row}
                  </View>
                );
              })}
            </ListSection>
          ) : null}

          {bot.codingTasks.length > 0 ? (
            <ListSection title={gt`Dispatched tasks`}>
              {bot.codingTasks.slice(0, 8).map((task, index) => {
                const targetEnv = task.targetEnvironmentId ?? environmentId;
                const shell = shellByKey.get(`${targetEnv}:${task.childThreadId}`);
                const needsAttention =
                  task.awaitingInput ||
                  shell?.hasPendingApprovals === true ||
                  shell?.hasPendingUserInput === true;
                const effectiveRunning =
                  !needsAttention &&
                  task.status === "running" &&
                  shell?.latestRun?.status !== "completed" &&
                  shell?.latestRun?.status !== "failed" &&
                  shell?.latestRun?.status !== "cancelled" &&
                  shell?.latestRun?.status !== "interrupted";
                const effectiveFailed =
                  !needsAttention &&
                  !effectiveRunning &&
                  (task.status === "failed" || shell?.latestRun?.status === "failed");
                const remoteLabel =
                  targetEnv !== environmentId
                    ? (task.targetEnvironmentLabel ?? envLabelById.get(targetEnv) ?? null)
                    : null;
                const row = (
                  <ListRow
                    leading={
                      needsAttention ? (
                        <StatusDot tone="warning" />
                      ) : effectiveRunning ? (
                        <StatusDot tone="info" />
                      ) : effectiveFailed ? (
                        <StatusDot tone="danger" />
                      ) : undefined
                    }
                    label={shell?.title ?? task.title ?? task.targetProjectId}
                    description={remoteLabel ?? undefined}
                    detail={
                      needsAttention
                        ? gt`Approval`
                        : effectiveRunning
                          ? gt`Running`
                          : effectiveFailed
                            ? gt`Failed`
                            : undefined
                    }
                    onPress={() => {
                      closeThen(() => onOpenThread(targetEnv, task.childThreadId));
                    }}
                  />
                );
                return index > 0 ? (
                  <Separated key={task.childThreadId}>{row}</Separated>
                ) : (
                  <View key={task.childThreadId}>{row}</View>
                );
              })}
            </ListSection>
          ) : null}

          <ListSection title={gt`Conversations`}>
            {botConversations.map((conv, index) => {
              const isCurrent = conv.id === threadId;
              const isHome = conv.id === homeThreadId;
              const convWaiting = conv.hasPendingApprovals || conv.hasPendingUserInput;
              const convRunning = !convWaiting && isRunActive(conv.latestRun?.status);
              const convFailed =
                !convWaiting && !convRunning && conv.latestRun?.status === "failed";
              const label =
                conv.title.trim().length > 0 && conv.title !== bot.profile.name
                  ? conv.title
                  : conv.latestRun !== null
                    ? bot.profile.name
                    : gt`New topic`;
              const row = (
                <ListRow
                  icon={
                    convWaiting || convRunning || convFailed
                      ? undefined
                      : isHome
                        ? "bubble.left.and.bubble.right"
                        : "bubble.left"
                  }
                  leading={
                    convWaiting ? (
                      <StatusDot tone="warning" />
                    ) : convRunning ? (
                      <StatusDot tone="info" />
                    ) : convFailed ? (
                      <StatusDot tone="danger" />
                    ) : undefined
                  }
                  label={label}
                  detail={
                    convWaiting
                      ? gt`Approval`
                      : convRunning
                        ? gt`Running`
                        : isHome
                          ? gt`Home`
                          : undefined
                  }
                  selected={isCurrent}
                  onPress={() => {
                    closeThen(!isCurrent ? () => onSelectConversation(conv.id) : undefined);
                  }}
                />
              );
              return index > 0 ? (
                <Separated key={conv.id}>{row}</Separated>
              ) : (
                <View key={conv.id}>{row}</View>
              );
            })}
            {botConversations.length > 0 ? (
              <Separated>
                <ListActionRow
                  disabled={creatingConversation}
                  icon="plus.bubble"
                  label={gt`New topic`}
                  onPress={() => void handleStartNewConversation()}
                />
              </Separated>
            ) : (
              <ListActionRow
                disabled={creatingConversation}
                icon="plus.bubble"
                label={gt`New topic`}
                onPress={() => void handleStartNewConversation()}
              />
            )}
          </ListSection>

          <ListSection title={gt`Workspace files`}>
            {workspaceFilesError ? (
              <ListActionRow
                icon="arrow.clockwise"
                label={gt`Retry loading workspace files`}
                description={workspaceFilesError}
                onPress={() => void refreshWorkspaceFiles()}
              />
            ) : null}
            {allWorkspaceFiles.map((fileEntry, index) => {
              const row = (
                <ListRow
                  icon="doc.text"
                  label={fileEntry.relativePath}
                  onPress={() => {
                    setActiveWorkspaceFile(fileEntry.relativePath);
                  }}
                />
              );
              return index > 0 || workspaceFilesError ? (
                <Separated key={fileEntry.relativePath}>{row}</Separated>
              ) : (
                <View key={fileEntry.relativePath}>{row}</View>
              );
            })}
            {hasThreadCwd && onOpenFilesInspector ? (
              <Separated>
                <ListRow
                  icon="folder"
                  label={gt`Browse all files`}
                  onPress={() => {
                    closeThen(onOpenFilesInspector);
                  }}
                />
              </Separated>
            ) : null}
          </ListSection>

          {botScheduledTasks.length > 0 ? (
            <ListSection title={gt`Schedules`}>
              {botScheduledTasks.map((task, index) => {
                const isRunning = runningScheduleId === task.id;
                const row = (
                  <View>
                    <ListToggleRow
                      icon="calendar.badge.clock"
                      label={task.title}
                      value={task.enabled}
                      onValueChange={(checked) =>
                        void setScheduledTaskEnabled({
                          environmentId,
                          input: { id: task.id, enabled: checked },
                        })
                      }
                    />
                    <View className="flex-row justify-end px-4 pb-2.5">
                      <Button
                        disabled={runningScheduleId !== null}
                        label={isRunning ? gt`Starting…` : gt`Run now`}
                        onPress={async () => {
                          setRunningScheduleId(task.id);
                          await runScheduledTaskNow({ environmentId, input: { id: task.id } });
                          setRunningScheduleId(null);
                        }}
                        size="compact"
                        tone="secondary"
                      />
                    </View>
                  </View>
                );
                return index > 0 ? (
                  <Separated key={task.id}>{row}</Separated>
                ) : (
                  <View key={task.id}>{row}</View>
                );
              })}
            </ListSection>
          ) : null}

          <ListSection>
            <ListRow
              icon="gearshape"
              label={gt`Manage bots & channels`}
              onPress={() => {
                closeThen(onOpenSettings);
              }}
            />
          </ListSection>
        </SheetScrollView>
      </Sheet>

      {editBotOpen ? (
        <BotEditorSheet
          availableEnvironments={environments.map((env) => ({
            environmentId: env.environmentId,
            label: env.label,
          }))}
          environmentId={environmentId}
          environmentLabel={hostLabel}
          onClose={() => setEditBotOpen(false)}
          profile={bot.profile}
        />
      ) : null}

      {activeWorkspaceFile !== null ? (
        <BotWorkspaceFileSheet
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
        />
      ) : null}
    </>
  );
}
