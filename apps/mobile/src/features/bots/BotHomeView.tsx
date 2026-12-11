import { useAtomValue } from "@effect/atom-react";
import type { BotId, EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { botClients } from "../../state/bots";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { openSettings } from "../settings/settings-navigation";
import { BotAvatar } from "./BotAvatar";

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
}

/**
 * Unified T3 Bot home view (PC-parity): pending approvals, group rooms, and bots in one native list.
 * Rendered inside Home when workspace mode is "bot", and reused by the standalone BotHub route.
 */
export function BotHomeView(props: { readonly searchQuery?: string; readonly embedded?: boolean }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const workspace = useWorkspaceTabControls();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const state = useAtomValue(botClients.aggregated);
  const allShells = useAtomValue(environmentThreadShells.liveNavigationThreadShellsAtom);
  const envLabelById = useSavedEnvironmentLabels();
  const showHostLabel = new Set(state.bots.map((entry) => entry.environmentId)).size > 1;

  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });
  const upsertRoom = useAtomCommand(botClients.upsertRoom, { reportFailure: false });

  const [creatingRoom, setCreatingRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState("");
  const [newRoomMembers, setNewRoomMembers] = useState<ReadonlyArray<BotId>>([]);

  const normalizedQuery = (props.searchQuery ?? "").trim().toLowerCase();
  const filteredBots =
    normalizedQuery.length === 0
      ? state.bots
      : state.bots.filter(
          (item) =>
            item.profile.name.toLowerCase().includes(normalizedQuery) ||
            item.profile.defaultModelSelection.model.toLowerCase().includes(normalizedQuery),
        );
  const filteredRooms =
    normalizedQuery.length === 0
      ? state.rooms
      : state.rooms.filter(
          (entry) =>
            entry.room.name.toLowerCase().includes(normalizedQuery) ||
            entry.members.some((m) => m.name.toLowerCase().includes(normalizedQuery)),
        );

  const roomTargetEnvId: EnvironmentId | null = (() => {
    const counts = new Map<EnvironmentId, number>();
    for (const entry of state.bots) {
      counts.set(entry.environmentId, (counts.get(entry.environmentId) ?? 0) + 1);
    }
    for (const [envId, count] of counts.entries()) {
      if (count >= 2) return envId;
    }
    return null;
  })();
  const roomCandidateBots = roomTargetEnvId
    ? state.bots.filter((entry) => entry.environmentId === roomTargetEnvId)
    : [];

  async function handleOpenBot(environmentId: EnvironmentId, botId: BotId) {
    const res = await openMainThread({ environmentId, input: { botId } });
    if (res._tag === "Success") {
      selectDetail({
        name: "Thread",
        params: { environmentId, threadId: res.value.threadId },
      });
    }
  }

  async function handleCreateRoom() {
    if (!roomTargetEnvId || !newRoomName.trim() || newRoomMembers.length === 0) return;
    const res = await upsertRoom({
      environmentId: roomTargetEnvId,
      input: {
        name: newRoomName.trim(),
        memberBotIds: [...newRoomMembers],
        defaultBotId: newRoomMembers[0] ?? null,
        maxRelayHops: 2,
      },
    });
    if (res._tag === "Success") {
      setCreatingRoom(false);
      setNewRoomName("");
      setNewRoomMembers([]);
      selectDetail({
        name: "BotRoom",
        params: {
          environmentId: String(roomTargetEnvId),
          roomId: String(res.value.room.id),
        },
      });
    }
  }

  const paddingTop = props.embedded ? (Platform.OS === "android" ? contentTopInset + 12 : 12) : 16;
  const paddingBottom = Math.max(
    props.embedded ? (workspace?.bottomClearance ?? 0) : 0,
    Math.max(insets.bottom, 18) + 24,
  );

  const hasAnyItems = state.bots.length > 0 || state.rooms.length > 0;

  return (
    <>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-4"
        contentContainerStyle={{ paddingTop, paddingBottom }}
      >
        {state.pendingPairings.length > 0 || state.pendingEscalations.length > 0 ? (
          <ListSection title={gt`Pending approvals`}>
            {state.pendingPairings.map(({ environmentId, pairing, channelName }, index) => {
              const row = (
                <View className="gap-2.5 px-4 py-3">
                  <View className="gap-0.5">
                    <Text textRole="body" className="font-t3-medium text-foreground">
                      {pairing.displayName ?? pairing.externalId}
                    </Text>
                    <Text textRole="footnote" className="text-foreground-muted">
                      <T>
                        Code <Var>{pairing.code}</Var> · <Var>{channelName}</Var>
                      </T>
                    </Text>
                  </View>
                  <View className="flex-row gap-2">
                    <Button
                      label={gt`Approve`}
                      onPress={() =>
                        void resolvePairing({
                          environmentId,
                          input: { id: pairing.id, decision: "approve" },
                        })
                      }
                      size="compact"
                      tone="primary"
                    />
                    <Button
                      label={gt`Reject`}
                      onPress={() =>
                        void resolvePairing({
                          environmentId,
                          input: { id: pairing.id, decision: "reject" },
                        })
                      }
                      size="compact"
                      tone="secondary"
                    />
                  </View>
                </View>
              );
              return index > 0 ? (
                <Separated key={pairing.id}>{row}</Separated>
              ) : (
                <View key={pairing.id}>{row}</View>
              );
            })}
            {state.pendingEscalations.map(({ environmentId, escalation, botName }, index) => {
              const row = (
                <View className="gap-2.5 px-4 py-3">
                  <View className="gap-0.5">
                    <Text textRole="body" className="font-t3-medium text-foreground">
                      {botName}
                    </Text>
                    <Text textRole="footnote" className="text-foreground-muted">
                      {escalation.summary}
                    </Text>
                  </View>
                  <View className="flex-row gap-2">
                    <Button
                      label={gt`Approve`}
                      onPress={() =>
                        void resolveEscalation({
                          environmentId,
                          input: { id: escalation.id, decision: "approve" },
                        })
                      }
                      size="compact"
                      tone="primary"
                    />
                    <Button
                      label={gt`Reject`}
                      onPress={() =>
                        void resolveEscalation({
                          environmentId,
                          input: { id: escalation.id, decision: "reject" },
                        })
                      }
                      size="compact"
                      tone="secondary"
                    />
                  </View>
                </View>
              );
              return index > 0 || state.pendingPairings.length > 0 ? (
                <Separated key={escalation.id}>{row}</Separated>
              ) : (
                <View key={escalation.id}>{row}</View>
              );
            })}
          </ListSection>
        ) : null}

        {!hasAnyItems ? (
          <View className="py-10">
            <EmptyState
              title={gt`No bots yet`}
              detail={gt`Create a persistent bot with its own memory and workspace, or connect Feishu and Telegram channels.`}
              actionLabel={gt`Configure bots & channels`}
              onAction={() => openSettings(navigation as never, "SettingsBots")}
            />
          </View>
        ) : (
          <>
            {filteredRooms.length > 0 ? (
              <ListSection title={gt`Groups`}>
                {filteredRooms.map(({ environmentId, room, members }, index) => {
                  const roomShells = allShells.filter(
                    (shell) =>
                      shell.environmentId === environmentId &&
                      String(shell.id).startsWith(`bot-room:${room.id}:`),
                  );
                  const roomShellByBotId = new Map(
                    roomShells.map(
                      (shell) =>
                        [String(shell.id).slice(`bot-room:${room.id}:`.length), shell] as const,
                    ),
                  );
                  const roomAlertCount = roomShells.filter(
                    (shell) => shell.hasPendingApprovals || shell.hasPendingUserInput,
                  ).length;
                  const roomWorking = roomShells.some((shell) => {
                    const status = shell.latestRun?.status;
                    return (
                      status === "queued" ||
                      status === "preparing" ||
                      status === "starting" ||
                      status === "running" ||
                      status === "waiting"
                    );
                  });
                  const row = (
                    <ListRow
                      leading={
                        <View className="flex-row items-center">
                          {members.slice(0, 2).map((member, mIndex) => {
                            const shell = roomShellByBotId.get(member.id);
                            const memberState = !member.enabled
                              ? "sleep"
                              : shell?.hasPendingApprovals || shell?.hasPendingUserInput
                                ? "alert"
                                : shell?.latestRun?.status === "queued" ||
                                    shell?.latestRun?.status === "preparing" ||
                                    shell?.latestRun?.status === "starting" ||
                                    shell?.latestRun?.status === "running" ||
                                    shell?.latestRun?.status === "waiting"
                                  ? "thinking"
                                  : shell?.latestRun?.status === "failed"
                                    ? "error"
                                    : "idle";
                            return (
                              <View className={mIndex > 0 ? "-ml-2" : ""} key={member.id}>
                                <BotAvatar avatar={member.avatar} size={22} state={memberState} />
                              </View>
                            );
                          })}
                        </View>
                      }
                      label={room.name}
                      description={
                        roomAlertCount > 0
                          ? gt`Needs approval`
                          : roomWorking
                            ? gt`Working…`
                            : members.map((m) => `@${m.name}`).join(" · ")
                      }
                      detail={roomAlertCount > 0 ? String(roomAlertCount) : String(members.length)}
                      onPress={() =>
                        selectDetail({
                          name: "BotRoom",
                          params: { environmentId: String(environmentId), roomId: String(room.id) },
                        })
                      }
                    />
                  );
                  return index > 0 ? (
                    <Separated key={`${environmentId}:${room.id}`}>{row}</Separated>
                  ) : (
                    <View key={`${environmentId}:${room.id}`}>{row}</View>
                  );
                })}
              </ListSection>
            ) : null}

            <ListSection title={gt`Bots`}>
              {filteredBots.length === 0 ? (
                <ListRowLayout label={gt`No matching bots`} disabled />
              ) : (
                filteredBots.map((item, index) => {
                  const bindingThreadIds = new Set(
                    item.bindings.map((binding) => binding.threadId),
                  );
                  const botThreads = allShells.filter(
                    (shell) =>
                      shell.environmentId === item.environmentId &&
                      !String(shell.id).startsWith("bot-room:") &&
                      (shell.projectId === item.profile.workspaceProjectId ||
                        bindingThreadIds.has(shell.id)),
                  );
                  const isBotThreadWorking = botThreads.some((shell) => {
                    const runStatus = shell.latestRun?.status;
                    return (
                      runStatus === "queued" ||
                      runStatus === "preparing" ||
                      runStatus === "starting" ||
                      runStatus === "running" ||
                      runStatus === "waiting"
                    );
                  });
                  const threadAlertCount = botThreads.filter(
                    (shell) => shell.hasPendingApprovals || shell.hasPendingUserInput,
                  ).length;
                  const runningTasks =
                    item.codingTasks.filter((task) => task.status === "running").length +
                    item.collaborations.filter((collab) => collab.status === "running").length;
                  const onlineChannels = item.channels.filter(
                    (ch) => ch.status?.state === "connected",
                  ).length;
                  const awaitingTaskCount = item.codingTasks.filter(
                    (task) => task.awaitingInput,
                  ).length;
                  const awaitingCollabCount = item.collaborations.filter(
                    (collab) => collab.awaitingInput,
                  ).length;
                  const alertCount =
                    threadAlertCount +
                    item.pendingPairings.length +
                    item.pendingEscalations.length +
                    awaitingTaskCount +
                    awaitingCollabCount;
                  const hostLabel = showHostLabel
                    ? envLabelById.get(item.environmentId)
                    : undefined;
                  const statusText =
                    alertCount > 0
                      ? gt`Needs approval`
                      : isBotThreadWorking
                        ? gt`Working…`
                        : runningTasks > 0
                          ? gt`${{ count: runningTasks }} running`
                          : item.channels.length > 0
                            ? gt`${{ online: onlineChannels }}/${{ total: item.channels.length }} online`
                            : item.profile.defaultModelSelection.model;
                  const description = hostLabel ? `${hostLabel} · ${statusText}` : statusText;
                  const row = (
                    <ListRow
                      leading={
                        <BotAvatar
                          avatar={item.profile.avatar}
                          size={28}
                          state={
                            !item.profile.enabled
                              ? "sleep"
                              : alertCount > 0
                                ? "alert"
                                : isBotThreadWorking
                                  ? "thinking"
                                  : runningTasks > 0
                                    ? "working"
                                    : "idle"
                          }
                        />
                      }
                      label={item.profile.name}
                      description={description}
                      detail={
                        alertCount > 0
                          ? String(alertCount)
                          : runningTasks > 0
                            ? String(runningTasks)
                            : undefined
                      }
                      onPress={() => void handleOpenBot(item.environmentId, item.profile.id)}
                    />
                  );
                  return index > 0 ? (
                    <Separated key={`${item.environmentId}:${item.profile.id}`}>{row}</Separated>
                  ) : (
                    <View key={`${item.environmentId}:${item.profile.id}`}>{row}</View>
                  );
                })
              )}
            </ListSection>

            <ListSection>
              {roomTargetEnvId ? (
                <ListActionRow
                  icon="person.2"
                  label={gt`New group`}
                  onPress={() => {
                    setNewRoomMembers(roomCandidateBots.slice(0, 2).map((b) => b.profile.id));
                    setCreatingRoom(true);
                  }}
                />
              ) : null}
              {roomTargetEnvId ? (
                <Separated>
                  <ListRow
                    icon="gearshape"
                    label={gt`Manage bots & channels`}
                    onPress={() => openSettings(navigation as never, "SettingsBots")}
                  />
                </Separated>
              ) : (
                <ListRow
                  icon="gearshape"
                  label={gt`Manage bots & channels`}
                  onPress={() => openSettings(navigation as never, "SettingsBots")}
                />
              )}
            </ListSection>
          </>
        )}
      </ScrollView>

      {creatingRoom ? (
        <Sheet onClose={() => setCreatingRoom(false)} title={gt`New group`}>
          <SheetScrollView className="flex-1" contentContainerClassName="gap-5 px-4 pt-3">
            <ListSection title={gt`Group name`}>
              <View className="p-3">
                <AppTextInput
                  onChangeText={setNewRoomName}
                  placeholder={gt`e.g. Incident War Room`}
                  value={newRoomName}
                />
              </View>
            </ListSection>

            <ListSection title={gt`Members`}>
              {roomCandidateBots.map(({ profile }, index) => {
                const selected = newRoomMembers.includes(profile.id);
                const row = (
                  <ListRow
                    leading={<BotAvatar avatar={profile.avatar} size={24} />}
                    label={profile.name}
                    selected={selected}
                    onPress={() =>
                      setNewRoomMembers((prev) =>
                        prev.includes(profile.id)
                          ? prev.filter((id) => id !== profile.id)
                          : [...prev, profile.id],
                      )
                    }
                  />
                );
                return index > 0 ? (
                  <Separated key={profile.id}>{row}</Separated>
                ) : (
                  <View key={profile.id}>{row}</View>
                );
              })}
            </ListSection>

            <Button
              disabled={!newRoomName.trim() || newRoomMembers.length === 0}
              label={gt`Create group`}
              onPress={() => void handleCreateRoom()}
              tone="primary"
            />
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
