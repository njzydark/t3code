import { useAtomValue } from "@effect/atom-react";
import type { BotId, BotRoomId, BotRoomMessage, EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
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
  const envLabelById = useSavedEnvironmentLabels();
  const showHostLabel = new Set(state.bots.map((entry) => entry.environmentId)).size > 1;

  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });
  const upsertRoom = useAtomCommand(botClients.upsertRoom, { reportFailure: false });
  const listRoomMessages = useAtomCommand(botClients.listRoomMessages, { reportFailure: false });
  const sendRoomMessage = useAtomCommand(botClients.sendRoomMessage, { reportFailure: false });

  const [selectedRoom, setSelectedRoom] = useState<{
    readonly environmentId: EnvironmentId;
    readonly roomId: BotRoomId;
  } | null>(null);
  const [roomMessages, setRoomMessages] = useState<ReadonlyArray<BotRoomMessage>>([]);
  const [roomDraft, setRoomDraft] = useState("");
  const [sendingRoom, setSendingRoom] = useState(false);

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

  const roomSnapshotRevision = state.rooms.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches room messages from RPC when selected room or room list changes
  useEffect(() => {
    if (!selectedRoom) return;
    let active = true;
    const limit = roomSnapshotRevision >= 0 ? 50 : 50;
    void listRoomMessages({
      environmentId: selectedRoom.environmentId,
      input: { roomId: selectedRoom.roomId, limit },
    }).then((res) => {
      if (!active) return;
      if (res._tag === "Success") {
        setRoomMessages(res.value.messages);
      }
    });
    return () => {
      active = false;
    };
  }, [selectedRoom, roomSnapshotRevision, listRoomMessages]);

  async function handleOpenBot(environmentId: EnvironmentId, botId: BotId) {
    const res = await openMainThread({ environmentId, input: { botId } });
    if (res._tag === "Success") {
      selectDetail({
        name: "Thread",
        params: { environmentId, threadId: res.value.threadId },
      });
    }
  }

  async function handleSendRoomMessage() {
    if (!selectedRoom || !roomDraft.trim() || sendingRoom) return;
    setSendingRoom(true);
    const text = roomDraft.trim();
    setRoomDraft("");
    const res = await sendRoomMessage({
      environmentId: selectedRoom.environmentId,
      input: { roomId: selectedRoom.roomId, text },
    });
    setSendingRoom(false);
    if (res._tag === "Success") {
      setRoomMessages((prev) => [...prev, res.value.message, ...res.value.triggeredMessages]);
    } else {
      setRoomDraft(text);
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
      setSelectedRoom({ environmentId: roomTargetEnvId, roomId: res.value.room.id });
    }
  }

  const activeScopedRoom = selectedRoom
    ? (state.rooms.find(
        (entry) =>
          entry.environmentId === selectedRoom.environmentId &&
          entry.room.id === selectedRoom.roomId,
      ) ?? null)
    : null;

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
                  const row = (
                    <ListRow
                      leading={
                        <View className="flex-row items-center">
                          {members.slice(0, 2).map((member, mIndex) => (
                            <View className={mIndex > 0 ? "-ml-2" : ""} key={member.id}>
                              <BotAvatar avatar={member.avatar} size={20} />
                            </View>
                          ))}
                        </View>
                      }
                      label={room.name}
                      description={members.map((m) => `@${m.name}`).join(" · ")}
                      detail={String(members.length)}
                      onPress={() => setSelectedRoom({ environmentId, roomId: room.id })}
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
                  const runningTasks =
                    item.codingTasks.filter((task) => task.status === "running").length +
                    item.collaborations.filter((collab) => collab.status === "running").length;
                  const onlineChannels = item.channels.filter(
                    (ch) => ch.status?.state === "connected",
                  ).length;
                  const awaitingCollabCount = item.collaborations.filter(
                    (collab) => collab.awaitingInput,
                  ).length;
                  const alertCount =
                    item.pendingPairings.length +
                    item.pendingEscalations.length +
                    awaitingCollabCount;
                  const hostLabel = showHostLabel
                    ? envLabelById.get(item.environmentId)
                    : undefined;
                  const statusText =
                    alertCount > 0
                      ? gt`Needs approval`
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
                          state={alertCount > 0 ? "alert" : runningTasks > 0 ? "thinking" : "idle"}
                        />
                      }
                      label={item.profile.name}
                      description={description}
                      detail={alertCount > 0 ? String(alertCount) : undefined}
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

      {activeScopedRoom ? (
        <Sheet onClose={() => setSelectedRoom(null)} title={activeScopedRoom.room.name}>
          <SheetScrollView className="flex-1" contentContainerClassName="gap-4 px-4 pt-3">
            {roomMessages.length === 0 ? (
              <View className="rounded-2xl bg-grouped-card p-4">
                <Text textRole="footnote" className="text-foreground-muted">
                  <T>No messages yet. Mention @BotName to route to specific bots.</T>
                </Text>
              </View>
            ) : (
              <View className="gap-2.5">
                {roomMessages.map((msg) => (
                  <View
                    className={`rounded-2xl p-3.5 ${
                      msg.senderKind === "user" ? "bg-primary/12" : "bg-grouped-card"
                    }`}
                    key={msg.id}
                  >
                    <Text textRole="footnote" className="font-t3-medium text-foreground">
                      {msg.senderLabel}
                      {msg.status === "running" ? ` · ${gt`Thinking…`}` : ""}
                    </Text>
                    {msg.text.trim().length > 0 ? (
                      <Text textRole="body" className="mt-1 text-foreground">
                        {msg.text}
                      </Text>
                    ) : null}
                    {msg.dispatchedThreadId ? (
                      <Pressable
                        className="mt-1.5"
                        onPress={() => {
                          const targetEnv = activeScopedRoom.environmentId;
                          const targetThread = msg.dispatchedThreadId!;
                          setSelectedRoom(null);
                          selectDetail({
                            name: "Thread",
                            params: { environmentId: targetEnv, threadId: targetThread },
                          });
                        }}
                      >
                        <Text textRole="footnote" className="font-t3-medium text-primary-text">
                          <T>Inspect thread</T>
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ))}
              </View>
            )}

            <View className="flex-row flex-wrap gap-1.5">
              {activeScopedRoom.members.map((member) => (
                <Pressable
                  className="rounded-full bg-subtle px-3 py-1.5 active:opacity-70"
                  key={member.id}
                  onPress={() =>
                    setRoomDraft((prev) =>
                      prev.length === 0 || prev.endsWith(" ")
                        ? `${prev}@${member.name} `
                        : `${prev} @${member.name} `,
                    )
                  }
                >
                  <Text textRole="footnote" className="font-t3-medium text-foreground">
                    @{member.name}
                  </Text>
                </Pressable>
              ))}
            </View>

            <View className="flex-row items-center gap-2">
              <AppTextInput
                className="min-w-0 flex-1"
                onChangeText={setRoomDraft}
                placeholder={gt`Message room…`}
                value={roomDraft}
              />
              <Button
                disabled={sendingRoom || !roomDraft.trim()}
                label={gt`Send`}
                onPress={() => void handleSendRoomMessage()}
                size="compact"
                tone="primary"
              />
            </View>
          </SheetScrollView>
        </Sheet>
      ) : null}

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
