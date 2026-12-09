import { useAtomValue } from "@effect/atom-react";
import type { BotId, BotRoomId, BotRoomMessage, EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { botClients } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { SettingsSection } from "../settings/components/SettingsSection";
import { openSettings } from "../settings/settings-navigation";
import { BotAvatar } from "./BotAvatar";

export function BotHubRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const state = useAtomValue(botClients.aggregated);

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches room messages from RPC when selected room or live snapshot updates
  useEffect(() => {
    if (!selectedRoom) return;
    let active = true;
    const limit = state ? 50 : 50;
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
  }, [selectedRoom, state, listRoomMessages]);

  async function handleOpenBot(environmentId: EnvironmentId, botId: BotId, forceNew = false) {
    const res = await openMainThread({
      environmentId,
      input: { botId, ...(forceNew ? { forceNew: true } : {}) },
    });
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
    const firstEnv = state.bots[0]?.environmentId;
    if (!firstEnv || !newRoomName.trim() || newRoomMembers.length === 0) return;
    const res = await upsertRoom({
      environmentId: firstEnv,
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
      setSelectedRoom({ environmentId: firstEnv, roomId: res.value.room.id });
    }
  }

  const activeScopedRoom = selectedRoom
    ? (state.rooms.find(
        (entry) =>
          entry.environmentId === selectedRoom.environmentId &&
          entry.room.id === selectedRoom.roomId,
      ) ?? null)
    : null;

  return (
    <ScrollView contentContainerClassName="gap-5 px-4 pb-10 pt-3">
      {state.pendingPairings.length > 0 || state.pendingEscalations.length > 0 ? (
        <SettingsSection title={gt`Pending approvals`}>
          <View className="gap-2 p-3">
            {state.pendingPairings.map(({ environmentId, pairing, channelName }) => (
              <View className="gap-2 rounded-xl border border-border p-3" key={pairing.id}>
                <Text className="font-t3-medium text-foreground">
                  {pairing.displayName ?? pairing.externalId}
                </Text>
                <Text textRole="footnote" className="text-foreground-muted">
                  <T>
                    Code <Var>{pairing.code}</Var> · <Var>{channelName}</Var>
                  </T>
                </Text>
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
                    tone="text"
                  />
                </View>
              </View>
            ))}
            {state.pendingEscalations.map(({ environmentId, escalation, botName }) => (
              <View className="gap-2 rounded-xl border border-border p-3" key={escalation.id}>
                <Text className="font-t3-medium text-foreground">{botName}</Text>
                <Text textRole="footnote" className="text-foreground-muted">
                  {escalation.summary}
                </Text>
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
                    tone="text"
                  />
                </View>
              </View>
            ))}
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title={gt`Bots`}>
        <View className="gap-2.5 p-3">
          {state.bots.length === 0 ? (
            <View className="gap-3 py-2">
              <Text className="text-foreground-muted">
                <T>No bots configured yet.</T>
              </Text>
              <Button
                label={gt`Configure bots & channels`}
                onPress={() => openSettings(navigation as never, "SettingsBots")}
                size="compact"
                tone="primary"
              />
            </View>
          ) : (
            state.bots.map((item) => {
              const runningTasks = item.dispatchedThreads.filter(
                (task) => task.status === "running",
              ).length;
              const onlineChannels = item.channels.filter(
                (ch) => ch.status?.state === "connected",
              ).length;
              const alertCount = item.pendingPairings.length + item.pendingEscalations.length;
              return (
                <View
                  className="flex-row items-center gap-3 rounded-xl border border-border p-3"
                  key={`${item.environmentId}:${item.profile.id}`}
                >
                  <BotAvatar
                    avatar={item.profile.avatar}
                    size={38}
                    state={alertCount > 0 ? "alert" : runningTasks > 0 ? "thinking" : "idle"}
                  />
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text className="font-t3-medium text-foreground">{item.profile.name}</Text>
                    <Text textRole="footnote" className="text-foreground-muted">
                      {runningTasks > 0 ? (
                        <T>
                          <Var>{runningTasks}</Var> running ·{" "}
                          <Var>{item.profile.defaultModelSelection.model}</Var>
                        </T>
                      ) : item.channels.length > 0 ? (
                        <T>
                          <Var>{onlineChannels}</Var>/<Var>{item.channels.length}</Var> online ·{" "}
                          <Var>{item.profile.defaultModelSelection.model}</Var>
                        </T>
                      ) : (
                        item.profile.defaultModelSelection.model
                      )}
                    </Text>
                  </View>
                  <Button
                    label={gt`Chat`}
                    onPress={() => void handleOpenBot(item.environmentId, item.profile.id)}
                    size="compact"
                    tone="primary"
                  />
                </View>
              );
            })
          )}
        </View>
      </SettingsSection>

      {state.bots.length > 0 ? (
        <SettingsSection title={gt`Group rooms`}>
          <View className="gap-3 p-3">
            {state.rooms.map(({ environmentId, room, members }) => {
              const isOpen =
                selectedRoom?.environmentId === environmentId && selectedRoom.roomId === room.id;
              return (
                <Pressable
                  className={`flex-row items-center gap-3 rounded-xl border p-3 ${
                    isOpen ? "border-primary bg-subtle" : "border-border"
                  }`}
                  key={`${environmentId}:${room.id}`}
                  onPress={() =>
                    setSelectedRoom(isOpen ? null : { environmentId, roomId: room.id })
                  }
                >
                  <View className="flex-row">
                    {members.slice(0, 3).map((member, index) => (
                      <View className={index > 0 ? "-ml-2" : ""} key={member.id}>
                        <BotAvatar avatar={member.avatar} size={26} />
                      </View>
                    ))}
                  </View>
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-foreground">{room.name}</Text>
                    <Text textRole="footnote" className="text-foreground-muted">
                      {members.map((m) => `@${m.name}`).join(" · ")}
                    </Text>
                  </View>
                </Pressable>
              );
            })}

            {activeScopedRoom ? (
              <View className="gap-2.5 rounded-xl border border-border bg-surface p-3">
                <Text className="font-t3-medium text-foreground">{activeScopedRoom.room.name}</Text>
                {roomMessages.length === 0 ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    <T>No messages yet. Mention @BotName to route to specific bots.</T>
                  </Text>
                ) : (
                  <View className="gap-2">
                    {roomMessages.map((msg) => (
                      <View
                        className={`rounded-xl p-2.5 ${
                          msg.senderKind === "user" ? "bg-primary/15" : "bg-subtle"
                        }`}
                        key={msg.id}
                      >
                        <Text textRole="footnote" className="font-t3-medium text-foreground">
                          {msg.senderLabel}
                          {msg.status === "running" ? ` · ${gt`Thinking…`}` : ""}
                        </Text>
                        {msg.text.trim().length > 0 ? (
                          <Text className="mt-1 text-foreground">{msg.text}</Text>
                        ) : null}
                        {msg.dispatchedThreadId ? (
                          <Pressable
                            className="mt-1"
                            onPress={() =>
                              selectDetail({
                                name: "Thread",
                                params: {
                                  environmentId: activeScopedRoom.environmentId,
                                  threadId: msg.dispatchedThreadId!,
                                },
                              })
                            }
                          >
                            <Text textRole="footnote" className="text-primary">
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
                      className="rounded-full bg-subtle px-2.5 py-1"
                      key={member.id}
                      onPress={() =>
                        setRoomDraft((prev) =>
                          prev.length === 0 || prev.endsWith(" ")
                            ? `${prev}@${member.name} `
                            : `${prev} @${member.name} `,
                        )
                      }
                    >
                      <Text textRole="footnote" className="text-foreground">
                        @{member.name}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                <View className="flex-row items-center gap-2">
                  <TextInput
                    className="min-w-0 flex-1 rounded-lg border border-border px-3 py-2 text-foreground"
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
              </View>
            ) : null}

            {creatingRoom ? (
              <View className="gap-2.5 rounded-xl border border-border p-3">
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-foreground"
                  onChangeText={setNewRoomName}
                  placeholder={gt`Room name (e.g. Incident War Room)`}
                  value={newRoomName}
                />
                <View className="flex-row flex-wrap gap-1.5">
                  {state.bots.map(({ profile }) => {
                    const selected = newRoomMembers.includes(profile.id);
                    return (
                      <Pressable
                        className={`rounded-full px-3 py-1 ${
                          selected ? "bg-primary" : "bg-subtle"
                        }`}
                        key={profile.id}
                        onPress={() =>
                          setNewRoomMembers((prev) =>
                            prev.includes(profile.id)
                              ? prev.filter((id) => id !== profile.id)
                              : [...prev, profile.id],
                          )
                        }
                      >
                        <Text
                          textRole="footnote"
                          className={selected ? "text-primary-foreground" : "text-foreground"}
                        >
                          {profile.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <View className="flex-row gap-2">
                  <Button
                    disabled={!newRoomName.trim() || newRoomMembers.length === 0}
                    label={gt`Create room`}
                    onPress={() => void handleCreateRoom()}
                    size="compact"
                    tone="primary"
                  />
                  <Button
                    label={gt`Cancel`}
                    onPress={() => setCreatingRoom(false)}
                    size="compact"
                    tone="text"
                  />
                </View>
              </View>
            ) : (
              <Button
                label={gt`New group room`}
                onPress={() => {
                  setNewRoomMembers(state.bots.slice(0, 2).map((b) => b.profile.id));
                  setCreatingRoom(true);
                }}
                size="compact"
                tone="secondary"
              />
            )}
          </View>
        </SettingsSection>
      ) : null}

      <Button
        label={gt`Manage bots & channels`}
        onPress={() => openSettings(navigation as never, "SettingsBots")}
        size="compact"
        tone="text"
      />
    </ScrollView>
  );
}
