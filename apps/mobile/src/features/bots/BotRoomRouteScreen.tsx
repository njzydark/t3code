import { useAtomValue } from "@effect/atom-react";
import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import {
  type BotId,
  type BotProfile,
  BotRoomId,
  type BotRoomMessage,
  EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView as RNScrollView,
  type ScrollViewInstance,
  View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { botClients } from "../../state/bots";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { BotAvatar } from "./BotAvatar";

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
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

export function BotRoomRouteScreen(
  props: StaticScreenProps<{
    readonly environmentId: string;
    readonly roomId: string;
  }>,
) {
  const gt = useGT();
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();

  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const roomId = BotRoomId.make(props.route.params.roomId);

  const aggregated = useAtomValue(botClients.aggregated);
  const allShells = useAtomValue(environmentThreadShells.liveNavigationThreadShellsAtom);
  const envLabelById = useSavedEnvironmentLabels();

  const listRoomMessages = useAtomCommand(botClients.listRoomMessages, { reportFailure: false });
  const sendRoomMessage = useAtomCommand(botClients.sendRoomMessage, { reportFailure: false });
  const upsertRoom = useAtomCommand(botClients.upsertRoom, { reportFailure: false });
  const deleteRoom = useAtomCommand(botClients.deleteRoom, { reportFailure: false });
  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });

  const scopedRoom =
    aggregated.rooms.find(
      (entry) => entry.environmentId === environmentId && entry.room.id === roomId,
    ) ?? null;
  const envBots = aggregated.bots
    .filter((entry) => entry.environmentId === environmentId)
    .map((entry) => entry.profile);
  const profileById = new Map<string, BotProfile>(envBots.map((p) => [p.id, p]));

  const [messages, setMessages] = useState<ReadonlyArray<BotRoomMessage>>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState(false);
  const [editName, setEditName] = useState("");
  const [editGroupSoul, setEditGroupSoul] = useState("");
  const [editMembers, setEditMembers] = useState<ReadonlyArray<BotId>>([]);
  const [savingEdit, setSavingEdit] = useState(false);

  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const roomKey = `${environmentId}:${roomId}`;
  const loading = loadedKey !== roomKey;
  const visibleMessages = loading ? [] : messages;

  const roomShells = allShells.filter(
    (shell) =>
      shell.environmentId === environmentId && String(shell.id).startsWith(`bot-room:${roomId}:`),
  );
  const roomShellByBotId = new Map(
    roomShells.map(
      (shell) => [String(shell.id).slice(`bot-room:${roomId}:`.length), shell] as const,
    ),
  );
  const roomShellSignal = roomShells
    .map(
      (shell) =>
        `${shell.id}:${shell.latestRun?.status ?? ""}:${shell.updatedAt}:${shell.hasPendingApprovals ? 1 : 0}:${shell.hasPendingUserInput ? 1 : 0}`,
    )
    .join("|");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes room transcript whenever the bot snapshot or member room threads update
  useEffect(() => {
    let active = true;
    const limit = aggregated && roomShellSignal.length >= 0 ? 100 : 100;
    void listRoomMessages({ environmentId, input: { roomId, limit } }).then((res) => {
      if (!active) return;
      if (res._tag === "Success") {
        setMessages(res.value.messages);
      }
      setLoadedKey(`${environmentId}:${roomId}`);
    });
    return () => {
      active = false;
    };
  }, [environmentId, roomId, listRoomMessages, aggregated, roomShellSignal]);

  const runningMessageBotIds = new Set(
    visibleMessages
      .filter((msg) => msg.status === "running" && msg.senderBotId !== null)
      .map((msg) => msg.senderBotId!),
  );
  const members = scopedRoom?.members ?? [];
  const memberStateById = new Map<string, BotAvatarVisualState>(
    members.map((member) => {
      if (!member.enabled) {
        return [member.id, "sleep"] as const;
      }
      const shell = roomShellByBotId.get(member.id);
      if (shell?.hasPendingApprovals || shell?.hasPendingUserInput) {
        return [member.id, "alert"] as const;
      }
      if (runningMessageBotIds.has(member.id) || isRunActive(shell?.latestRun?.status)) {
        return [member.id, "thinking"] as const;
      }
      if (shell?.latestRun?.status === "failed") {
        return [member.id, "error"] as const;
      }
      return [member.id, "idle"] as const;
    }),
  );
  const alertMembers = members.filter((m) => memberStateById.get(m.id) === "alert");
  const thinkingMembers = members.filter((m) => {
    const memberState = memberStateById.get(m.id);
    return memberState === "thinking" || memberState === "working";
  });

  const headerStatusText =
    alertMembers.length > 0
      ? gt`Needs approval`
      : thinkingMembers.length > 0
        ? gt`${{ names: thinkingMembers.map((m) => m.name).join(", ") }} replying…`
        : gt`${{ count: members.length }} members`;
  const headerStatusClass =
    alertMembers.length > 0
      ? "text-warning-foreground"
      : thinkingMembers.length > 0
        ? "text-primary-text"
        : "text-foreground-muted";
  const hostLabel = envLabelById.get(environmentId) ?? gt`This machine`;

  async function handleSend() {
    const text = draft.trim();
    if (!text || sending || !scopedRoom) return;
    setSending(true);
    setDraft("");
    const res = await sendRoomMessage({
      environmentId,
      input: { roomId, text },
    });
    setSending(false);
    if (res._tag === "Success") {
      setMessages((prev) => [...prev, res.value.message, ...res.value.triggeredMessages]);
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);
    } else {
      setDraft(text);
    }
  }

  function handleInspectThread(targetThreadId: ThreadId) {
    navigation.dispatch(
      StackActions.push("Thread", {
        environmentId: String(environmentId),
        threadId: String(targetThreadId),
      }),
    );
  }

  async function handleOpenMemberThread(member: BotProfile) {
    setDetailsOpen(false);
    const existingShell = roomShellByBotId.get(member.id);
    if (existingShell && existingShell.deletedAt === null) {
      handleInspectThread(existingShell.id);
      return;
    }
    const res = await openMainThread({ environmentId, input: { botId: member.id } });
    if (res._tag === "Success") {
      handleInspectThread(res.value.threadId);
    }
  }

  function handleOpenEdit() {
    if (!scopedRoom) return;
    setEditName(scopedRoom.room.name);
    setEditGroupSoul(scopedRoom.room.groupSoul ?? "");
    setEditMembers(scopedRoom.room.memberBotIds);
    setDetailsOpen(false);
    setEditingRoom(true);
  }

  async function handleSaveEdit() {
    if (!scopedRoom || !editName.trim() || editMembers.length === 0 || savingEdit) return;
    setSavingEdit(true);
    const defaultBotId =
      scopedRoom.room.defaultBotId && editMembers.includes(scopedRoom.room.defaultBotId)
        ? scopedRoom.room.defaultBotId
        : (editMembers[0] ?? null);
    const res = await upsertRoom({
      environmentId,
      input: {
        id: scopedRoom.room.id,
        name: editName.trim(),
        memberBotIds: [...editMembers],
        defaultBotId,
        groupSoul: editGroupSoul.trim().length > 0 ? editGroupSoul.trim() : null,
        maxRelayHops: scopedRoom.room.maxRelayHops,
      },
    });
    setSavingEdit(false);
    if (res._tag === "Success") {
      setEditingRoom(false);
    }
  }

  function handleConfirmDelete() {
    if (!scopedRoom) return;
    Dialog.confirm({
      title: gt`Delete "${{ name: scopedRoom.room.name }}"?`,
      message: gt`Room history will be removed. Individual bot workspaces stay intact.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: async () => {
        const res = await deleteRoom({ environmentId, input: { id: scopedRoom.room.id } });
        if (res._tag === "Success") {
          setDetailsOpen(false);
          goBack();
        }
      },
    });
  }

  if (!scopedRoom) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar title={gt`Group room`} onBackToList={goBack} hideBottomBorder />
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState
            title={gt`Group room not found`}
            detail={gt`This group may have been deleted or its environment is disconnected.`}
            actionLabel={gt`Go back`}
            onAction={goBack}
          />
        </View>
      </View>
    );
  }

  const paddingTop = Platform.OS === "android" ? contentTopInset + 12 : 12;
  const memberStatesVersion = members
    .map((m) => `${m.id}:${memberStateById.get(m.id) ?? "idle"}`)
    .join(",");

  return (
    <>
      <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1 bg-screen">
        <AppBar
          title={scopedRoom.room.name}
          titleContent={
            <Pressable
              accessibilityHint={gt`Open group details, members, and settings`}
              accessibilityLabel={`${scopedRoom.room.name}, ${headerStatusText}`}
              accessibilityRole="button"
              className="flex-row items-center justify-center gap-2 self-center px-1"
              onPress={() => setDetailsOpen(true)}
            >
              <View className="flex-row items-center">
                {members.slice(0, 3).map((member, index) => {
                  const state = memberStateById.get(member.id) ?? "idle";
                  return (
                    <View
                      className={index > 0 ? "-ml-1.5" : ""}
                      key={member.id}
                      style={{ zIndex: state !== "idle" ? 10 : 3 - index }}
                    >
                      <BotAvatar avatar={member.avatar} size={22} state={state} />
                    </View>
                  );
                })}
              </View>
              <View className="items-center">
                <Text
                  className="font-t3-semibold text-foreground"
                  numberOfLines={1}
                  style={{ fontSize: 15, lineHeight: 18 }}
                >
                  {scopedRoom.room.name}
                </Text>
                <Text
                  className={headerStatusClass}
                  numberOfLines={1}
                  style={{ fontSize: 11, lineHeight: 13 }}
                >
                  {headerStatusText}
                </Text>
              </View>
            </Pressable>
          }
          optionsVersion={`room:${roomId}:${scopedRoom.room.name}:${memberStatesVersion}:${headerStatusText}`}
          onBackToList={goBack}
          actions={[
            {
              accessibilityLabel: gt`Group details & actions`,
              icon: "ellipsis",
              tintColor: alertMembers.length > 0 ? "#f59e0b" : undefined,
              onPress: () => setDetailsOpen(true),
            },
          ]}
          hideBottomBorder
        />

        <ScreenScrollView
          ref={scrollRef}
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-3.5 px-4"
          contentContainerStyle={{ paddingTop, paddingBottom: 16 }}
          onContentSizeChange={() => {
            if (visibleMessages.length > 0) {
              scrollRef.current?.scrollToEnd({ animated: false });
            }
          }}
        >
          {loading ? (
            <View className="items-center py-12">
              <AppActivityIndicator />
            </View>
          ) : visibleMessages.length === 0 ? (
            <View className="items-center gap-3 px-4 py-12">
              <View className="flex-row items-center">
                {members.slice(0, 5).map((member, index) => (
                  <View className={index > 0 ? "-ml-2" : ""} key={member.id}>
                    <BotAvatar
                      avatar={member.avatar}
                      size={36}
                      state={memberStateById.get(member.id) ?? "idle"}
                    />
                  </View>
                ))}
              </View>
              <Text textRole="title" className="text-center font-t3-semibold text-foreground">
                {scopedRoom.room.name}
              </Text>
              <Text textRole="footnote" className="text-center text-foreground-muted">
                <T>
                  Mention one or more bots with @Name to run them in parallel, or send a message
                  directly to the default responder.
                </T>
              </Text>
            </View>
          ) : (
            visibleMessages.map((msg) => {
              const isUser = msg.senderKind === "user";
              const botProfile = msg.senderBotId ? profileById.get(msg.senderBotId) : undefined;
              if (isUser) {
                return (
                  <View className="flex-row justify-end" key={msg.id}>
                    <View className="max-w-[82%] rounded-2xl bg-primary/12 px-3.5 py-2.5">
                      <Text textRole="body" className="text-foreground">
                        {msg.text}
                      </Text>
                    </View>
                  </View>
                );
              }
              return (
                <View className="flex-row items-start gap-2.5" key={msg.id}>
                  {botProfile ? (
                    <View className="pt-0.5">
                      <BotAvatar
                        avatar={botProfile.avatar}
                        size={24}
                        state={
                          msg.status === "running"
                            ? "thinking"
                            : msg.status === "failed"
                              ? "error"
                              : "idle"
                        }
                      />
                    </View>
                  ) : null}
                  <View className="min-w-0 flex-1 rounded-2xl bg-grouped-card px-3.5 py-2.5">
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <Text textRole="footnote" className="font-t3-semibold text-foreground">
                        {msg.senderLabel}
                      </Text>
                      {msg.hopDepth > 0 ? (
                        <Text textRole="caption" className="text-foreground-subtle">
                          <T>
                            Relay #<Var>{msg.hopDepth}</Var>
                          </T>
                        </Text>
                      ) : null}
                      {msg.status === "running" ? (
                        <Text textRole="caption" className="text-primary-text">
                          <T>Thinking…</T>
                        </Text>
                      ) : msg.status === "failed" ? (
                        <Text textRole="caption" className="text-danger-foreground">
                          <T>Failed</T>
                        </Text>
                      ) : null}
                    </View>
                    {msg.text.trim().length > 0 ? (
                      <Text textRole="body" className="mt-1 text-foreground">
                        {msg.text}
                      </Text>
                    ) : null}
                    {msg.dispatchedThreadId ? (
                      <Pressable
                        className="mt-2 self-start active:opacity-70"
                        onPress={() => handleInspectThread(msg.dispatchedThreadId!)}
                      >
                        <Text textRole="footnote" className="font-t3-medium text-primary-text">
                          <T>Inspect thread</T>
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
        </ScreenScrollView>

        <View
          className="border-t border-border-subtle bg-screen px-3 pt-2"
          style={{ paddingBottom: Math.max(insets.bottom, 10) }}
        >
          <RNScrollView
            className="mb-2"
            contentContainerClassName="flex-row items-center gap-1.5"
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
          >
            {members.map((member) => {
              const memberState = memberStateById.get(member.id) ?? "idle";
              return (
                <Pressable
                  className="flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
                  key={member.id}
                  onPress={() =>
                    setDraft((prev) =>
                      prev.length === 0 || prev.endsWith(" ")
                        ? `${prev}@${member.name} `
                        : `${prev} @${member.name} `,
                    )
                  }
                >
                  <BotAvatar avatar={member.avatar} size={16} state={memberState} />
                  <Text
                    textRole="footnote"
                    className={
                      memberState === "alert"
                        ? "font-t3-medium text-warning-foreground"
                        : memberState === "thinking"
                          ? "font-t3-medium text-primary-text"
                          : "font-t3-medium text-foreground"
                    }
                  >
                    @{member.name}
                  </Text>
                </Pressable>
              );
            })}
          </RNScrollView>

          <View className="flex-row items-center gap-2">
            <AppTextInput
              className="min-w-0 flex-1"
              onChangeText={setDraft}
              placeholder={gt`Message room…`}
              value={draft}
            />
            <Button
              disabled={sending || !draft.trim()}
              label={gt`Send`}
              onPress={() => void handleSend()}
              size="compact"
              tone="primary"
            />
          </View>
        </View>
      </KeyboardAvoidingView>

      {detailsOpen ? (
        <Sheet onClose={() => setDetailsOpen(false)} title={gt`Group details`}>
          <SheetScrollView className="flex-1" contentContainerClassName="gap-5 px-4 pt-3 pb-8">
            <View className="items-center gap-2 rounded-2xl bg-grouped-card px-4 py-5">
              <View className="flex-row items-center">
                {members.slice(0, 5).map((member, index) => (
                  <View className={index > 0 ? "-ml-2" : ""} key={member.id}>
                    <BotAvatar
                      avatar={member.avatar}
                      size={40}
                      state={memberStateById.get(member.id) ?? "idle"}
                    />
                  </View>
                ))}
              </View>
              <View className="items-center gap-0.5">
                <Text textRole="title" className="font-t3-semibold text-foreground">
                  {scopedRoom.room.name}
                </Text>
                <Text textRole="footnote" className="text-foreground-muted">
                  {headerStatusText}
                </Text>
              </View>
              <View className="mt-1">
                <Button
                  label={gt`Edit group`}
                  onPress={handleOpenEdit}
                  size="compact"
                  tone="secondary"
                />
              </View>
            </View>

            <ListSection title={gt`Info`}>
              <ListRowLayout icon="desktopcomputer" label={gt`Host machine`} detail={hostLabel} />
              <Separated>
                <ListRowLayout
                  icon="arrow.left.arrow.right"
                  label={gt`Max relay hops`}
                  detail={String(scopedRoom.room.maxRelayHops)}
                />
              </Separated>
              {scopedRoom.room.groupSoul ? (
                <Separated>
                  <ListRowLayout
                    icon="doc.text"
                    label={gt`Group soul`}
                    description={scopedRoom.room.groupSoul}
                  />
                </Separated>
              ) : null}
            </ListSection>

            <ListSection title={gt`Members`}>
              {members.map((member, index) => {
                const state = memberStateById.get(member.id) ?? "idle";
                const isDefault = scopedRoom.room.defaultBotId === member.id;
                const row = (
                  <ListRow
                    leading={<BotAvatar avatar={member.avatar} size={28} state={state} />}
                    label={member.name}
                    description={member.defaultModelSelection.model}
                    detail={
                      state === "alert"
                        ? gt`Approval`
                        : state === "thinking"
                          ? gt`Replying…`
                          : isDefault
                            ? gt`Default`
                            : undefined
                    }
                    onPress={() => void handleOpenMemberThread(member)}
                  />
                );
                return index > 0 ? (
                  <Separated key={member.id}>{row}</Separated>
                ) : (
                  <View key={member.id}>{row}</View>
                );
              })}
            </ListSection>

            <ListSection>
              <ListActionRow
                icon="trash"
                label={gt`Delete group`}
                onPress={handleConfirmDelete}
                tone="danger"
              />
            </ListSection>
          </SheetScrollView>
        </Sheet>
      ) : null}

      {editingRoom ? (
        <Sheet onClose={() => setEditingRoom(false)} title={gt`Edit group`}>
          <SheetScrollView className="flex-1" contentContainerClassName="gap-5 px-4 pt-3 pb-8">
            <ListSection title={gt`Group name`}>
              <View className="p-3">
                <AppTextInput
                  onChangeText={setEditName}
                  placeholder={gt`e.g. Incident War Room`}
                  value={editName}
                />
              </View>
            </ListSection>

            <ListSection title={gt`Group soul`}>
              <View className="p-3">
                <AppTextInput
                  multiline
                  onChangeText={setEditGroupSoul}
                  placeholder={gt`Optional shared rules for bots in this group…`}
                  value={editGroupSoul}
                />
              </View>
            </ListSection>

            <ListSection title={gt`Members`}>
              {envBots.map((profile, index) => {
                const selected = editMembers.includes(profile.id);
                const row = (
                  <ListRow
                    leading={<BotAvatar avatar={profile.avatar} size={24} />}
                    label={profile.name}
                    selected={selected}
                    onPress={() =>
                      setEditMembers((prev) =>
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
              disabled={savingEdit || !editName.trim() || editMembers.length === 0}
              label={savingEdit ? gt`Saving…` : gt`Save changes`}
              onPress={() => void handleSaveEdit()}
              tone="primary"
            />
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
