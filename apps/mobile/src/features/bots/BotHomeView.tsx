import { BOT_RESULT_LABELS, botListActivity } from "@t3tools/client-runtime/state/bots";
import type { BotId, BotProfile, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useLayoutEffect, useReducer, useState, type ComponentProps, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { usePaneRole } from "../../components/ui/Pane";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { useStableCallback } from "../../lib/useStableCallback";
import { EmptyState } from "../../components/ui/EmptyState";
import { RowPressable } from "../../components/ui/RowPressable";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useRelativeTime } from "../../components/RelativeTime";
import { botClients } from "../../state/bots";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { openSettings } from "../settings/settings-navigation";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { BotRowMotion, createBotListMotion } from "./botListMotion";
import { BotAvatar } from "./BotAvatar";

function ConversationRow(props: {
  readonly section: ReturnType<typeof createBotListMotion>["bots"];
  readonly leading: ReactNode;
  readonly label: string;
  readonly description: string;
  readonly detail?: string;
  readonly descriptionLines?: number;
  readonly separated: boolean;
  readonly onPress: () => void;
}) {
  const [row] = useState(props.section.createRow);
  return (
    <RowPressable
      onLayout={row.onLayout}
      accessibilityRole="button"
      accessibilityLabel={[props.label, props.description, props.detail].filter(Boolean).join(", ")}
      className="flex-row items-center gap-3 pl-4 active:bg-row-hover"
      onPress={props.onPress}
    >
      <View className="w-12 items-center justify-center">
        <BotRowMotion value={row.observe}>{props.leading}</BotRowMotion>
      </View>
      <View
        className="min-w-0 flex-1 gap-1 border-border py-3.5 pr-4"
        style={{ borderTopWidth: props.separated ? StyleSheet.hairlineWidth : 0 }}
      >
        <View className="flex-row flex-wrap items-baseline justify-between gap-x-2">
          <Text textRole="body" className="font-t3-semibold" numberOfLines={2}>
            {props.label}
          </Text>
          {props.detail ? (
            <Text textRole="label" className="text-foreground-muted">
              {props.detail}
            </Text>
          ) : null}
        </View>
        <Text
          textRole="footnote"
          className="text-foreground-muted"
          numberOfLines={props.descriptionLines}
        >
          {props.description}
        </Text>
      </View>
    </RowPressable>
  );
}

function SectionHeading({ title }: { readonly title: string }) {
  return (
    <Text
      accessibilityRole="header"
      textRole="footnote"
      className="px-4 font-t3-medium text-foreground-muted"
    >
      {title}
    </Text>
  );
}

function BotResultRow({
  completedAt,
  ...props
}: ComponentProps<typeof ConversationRow> & { completedAt: string }) {
  const time = useRelativeTime(completedAt);
  return <ConversationRow {...props} detail={time} />;
}

function BotRow(props: {
  readonly section: ComponentProps<typeof ConversationRow>["section"];
  readonly environmentId: EnvironmentId;
  readonly profile: BotProfile;
  readonly separated: boolean;
  readonly description: string;
  readonly avatarState: ReturnType<typeof botListActivity>["avatarState"];
  readonly count: number;
  readonly completedAt: string | undefined;
  readonly threadId: ThreadId | undefined;
  readonly onOpen: (environmentId: EnvironmentId, botId: BotId, threadId?: ThreadId) => void;
}) {
  const { onOpen } = props;
  const row = {
    section: props.section,
    label: props.profile.name,
    separated: props.separated,
    description: props.description,
    onPress: () => onOpen(props.environmentId, props.profile.id, props.threadId),
    leading: (
      <BotAvatar
        avatar={props.profile.avatar}
        size={48}
        state={props.avatarState}
        celebrateOnIdle={false}
      />
    ),
  };
  return props.completedAt ? (
    <BotResultRow {...row} completedAt={props.completedAt} />
  ) : (
    <ConversationRow {...row} detail={props.count ? String(props.count) : undefined} />
  );
}

function Separated({ children }: { readonly children: ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
}

/**
 * Unified T3 Bot home view (PC-parity): pending approvals, group rooms, and bots in one native list.
 * Rendered inside Home when workspace mode is "bot", and reused by the standalone BotHub route.
 */
export function BotHomeView(props: {
  readonly searchQuery?: string;
  readonly embedded?: boolean;
  readonly visible?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const workspace = useWorkspaceTabControls();
  const navigation = useNavigation();
  const select = useSelectWorkspaceDetail();
  const [motion] = useState(createBotListMotion);
  const [, reconcileSelection] = useReducer((n: number) => n + 1, 0);
  const focused = useIsFocused();
  const active = useAppActive();
  const reduced = useReduceMotionEnabled();
  // The native iPad primary column stays visible when focus moves to the detail.
  const sidebar = usePaneRole() === "sidebar";
  const visible = (props.visible ?? true) && (sidebar || focused);
  const play = active && !reduced && visible;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile native playback after dispatch, including cancelled selections that never blur
  useLayoutEffect(() => {
    motion.setActive(play);
  });

  function selectDetail(detail: Parameters<typeof select>[0]) {
    if (sidebar) return select(detail);
    // Selection starts loading cached Markdown synchronously, before Home blurs.
    motion.setActive(false);
    select(detail);
    reconcileSelection();
  }
  const state = useAtomValueWhileVisible(botClients.aggregated, visible);
  const allShells = useAtomValueWhileVisible(
    environmentThreadShells.liveNavigationThreadShellsAtom,
    visible,
  );
  const shellByKey = new Map(
    allShells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell] as const),
  );
  const envLabelById = useSavedEnvironmentLabels();
  const showHostLabel = new Set(state.bots.map((entry) => entry.environmentId)).size > 1;

  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });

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

  const handleOpenBot = useStableCallback(
    async (environmentId: EnvironmentId, botId: BotId, resultThreadId?: ThreadId) => {
      let threadId = resultThreadId;
      if (!threadId) {
        const res = await openMainThread({ environmentId, input: { botId } });
        if (res._tag !== "Success") return;
        threadId = res.value.threadId;
      }
      selectDetail({ name: "Thread", params: { environmentId, threadId } });
    },
  );

  const paddingTop =
    (props.embedded && Platform.OS === "android" ? contentTopInset : 0) +
    (filteredRooms.length ? 12 : 4);
  const paddingBottom = Math.max(
    props.embedded ? (workspace?.bottomClearance ?? 0) : 0,
    Math.max(insets.bottom, 18) + 24,
  );

  const hasAnyItems = state.bots.length > 0 || state.rooms.length > 0;

  return (
    <ScrollView
      onLayout={motion.onLayout}
      onScroll={motion.onScroll}
      scrollEventThrottle={64}
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
      className="flex-1"
      contentContainerClassName="gap-4"
      contentContainerStyle={{ paddingTop, paddingBottom }}
    >
      {state.pendingPairings.length > 0 || state.pendingEscalations.length > 0 ? (
        <View className="px-4 pt-2">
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
        </View>
      ) : null}

      {!hasAnyItems ? (
        <View className="px-4 py-10">
          <EmptyState
            title={gt`No bots yet`}
            detail={gt`Create a persistent bot with its own memory and workspace, or connect Feishu and Telegram channels.`}
            actionLabel={gt`Configure bots & channels`}
            onAction={() => openSettings(navigation, "SettingsBots")}
          />
        </View>
      ) : (
        <>
          {filteredRooms.length > 0 ? (
            <View onLayout={motion.groups.onLayout}>
              <SectionHeading title={gt`Groups`} />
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
                return (
                  <ConversationRow
                    section={motion.groups}
                    key={`${environmentId}:${room.id}`}
                    separated={index > 0}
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
                              <BotAvatar
                                avatar={member.avatar}
                                celebrateOnIdle={false}
                                size={members.length === 1 ? 48 : 28}
                                state={memberState}
                              />
                            </View>
                          );
                        })}
                      </View>
                    }
                    label={room.name}
                    descriptionLines={2}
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
              })}
            </View>
          ) : null}

          <View onLayout={motion.bots.onLayout}>
            {filteredRooms.length > 0 && filteredBots.length > 0 ? (
              <SectionHeading title={gt`Bots`} />
            ) : null}
            {filteredBots.length === 0 && filteredRooms.length === 0 ? (
              <Text
                textRole="body"
                className="px-4 py-6 text-center text-foreground-muted"
              >{gt`No matching bots`}</Text>
            ) : null}
            {filteredBots.map((item, index) => {
              const {
                avatarState,
                approvals,
                alertCount,
                working: isBotThreadWorking,
                runningTasks,
                result,
              } = botListActivity(item, allShells, shellByKey);
              const onlineChannels = item.channels.filter(
                (ch) => ch.status?.state === "connected",
              ).length;
              const hostLabel = showHostLabel ? envLabelById.get(item.environmentId) : undefined;
              const statusText =
                avatarState === "sleep"
                  ? gt`Paused`
                  : result
                    ? m(BOT_RESULT_LABELS[result.status])
                    : alertCount > 0
                      ? approvals
                        ? gt`Needs approval`
                        : gt`Needs attention`
                      : avatarState === "thinking"
                        ? m(msg("Thinking…"))
                        : isBotThreadWorking
                          ? gt`Working…`
                          : runningTasks > 0
                            ? gt`${{ count: runningTasks }} running`
                            : item.channels.length > 0
                              ? gt`${{ online: onlineChannels }}/${{ total: item.channels.length }} online`
                              : item.profile.defaultModelSelection.model;
              const description = hostLabel ? `${hostLabel} · ${statusText}` : statusText;
              return (
                <BotRow
                  key={`${item.environmentId}:${item.profile.id}`}
                  section={motion.bots}
                  profile={item.profile}
                  environmentId={item.environmentId}
                  separated={index > 0}
                  description={description}
                  avatarState={avatarState}
                  count={alertCount || runningTasks}
                  threadId={result?.threadId}
                  completedAt={result?.completedAt}
                  onOpen={handleOpenBot}
                />
              );
            })}
          </View>
        </>
      )}
    </ScrollView>
  );
}
