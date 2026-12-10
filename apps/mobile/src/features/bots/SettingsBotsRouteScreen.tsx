import { useAtomValue } from "@effect/atom-react";
import type {
  BotChannel,
  BotChannelStatus,
  BotProfile,
  EnvironmentId,
  RuntimeMode,
  ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { botClients } from "../../state/bots";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { BotAvatar } from "./BotAvatar";
import { BotEditorSheet } from "./BotEditorSheet";
import { ChannelEditorSheet } from "./ChannelEditorSheet";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
}

function runtimeModeCompactLabel(gt: ReturnType<typeof useGT>, mode: RuntimeMode): string {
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

function channelStatusLabel(
  gt: ReturnType<typeof useGT>,
  state: BotChannelStatus["state"] | undefined,
): string {
  switch (state) {
    case "connected":
      return gt`Connected`;
    case "connecting":
      return gt`Connecting`;
    case "reconnecting":
      return gt`Reconnecting`;
    case "error":
      return gt`Error`;
    default:
      return gt`Disabled`;
  }
}

function formatBotModelSummary(
  profile: BotProfile,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find(
    (entry) => entry.instanceId === profile.defaultModelSelection.instanceId,
  );
  const model = provider?.models.find(
    (entry) => entry.slug === profile.defaultModelSelection.model,
  );
  const providerName = provider?.displayName ?? profile.defaultModelSelection.instanceId;
  const modelName = model?.name ?? profile.defaultModelSelection.model;
  return `${providerName} · ${modelName}`;
}

export function SettingsBotsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const selectDetail = useSelectWorkspaceDetail();

  const targetEnv = selectedTargets[0] ?? null;
  const targetEnvId: EnvironmentId | null = targetEnv?.environmentId ?? null;

  const snapshotResult = useAtomValue(
    botClients.snapshot({
      environmentId: targetEnvId ?? ("" as EnvironmentId),
      input: {},
    }),
  );
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(targetEnvId ?? ("" as EnvironmentId))) ??
    EMPTY_PROVIDERS;

  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });

  const [botSheet, setBotSheet] = useState<
    { readonly open: false } | { readonly open: true; readonly profile: BotProfile | null }
  >({ open: false });
  const [channelSheet, setChannelSheet] = useState<
    { readonly open: false } | { readonly open: true; readonly channel: BotChannel | null }
  >({ open: false });

  const snapshot =
    targetEnvId !== null && AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const profiles = snapshot?.profiles ?? [];
  const channels = snapshot?.channels ?? [];
  const statuses = new Map((snapshot?.statuses ?? []).map((s) => [s.channelId, s] as const));
  const pendingPairings = snapshot?.pendingPairings ?? [];
  const pendingEscalations = snapshot?.pendingEscalations ?? [];
  const profileNameById = new Map(profiles.map((profile) => [profile.id, profile.name] as const));

  async function handleOpenBot(profile: BotProfile) {
    if (!targetEnvId) return;
    const res = await openMainThread({ environmentId: targetEnvId, input: { botId: profile.id } });
    if (res._tag === "Success") {
      selectDetail({
        name: "Thread",
        params: { environmentId: targetEnvId, threadId: res.value.threadId },
      });
    }
  }

  return (
    <SettingsScreen title={gt`Bots & channels`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {targetEnvId === null ? (
          <View className="py-10">
            <EmptyState
              title={gt`No environment connected`}
              detail={gt`Connect to an environment to manage bots and messaging channels.`}
            />
          </View>
        ) : (
          <>
            {pendingPairings.length > 0 || pendingEscalations.length > 0 ? (
              <ListSection title={gt`Pending approvals`}>
                {pendingPairings.map((pairing, index) => {
                  const row = (
                    <View className="gap-2.5 px-4 py-3">
                      <View className="gap-0.5">
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {pairing.displayName ?? pairing.externalId}
                        </Text>
                        <Text textRole="footnote" className="text-foreground-muted">
                          <T>
                            Code <Var>{pairing.code}</Var> · <Var>{pairing.targetKind}</Var> ·{" "}
                            <Var>{pairing.externalId}</Var>
                          </T>
                        </Text>
                      </View>
                      <View className="flex-row gap-2">
                        <Button
                          label={gt`Approve`}
                          onPress={() =>
                            void resolvePairing({
                              environmentId: targetEnvId,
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
                              environmentId: targetEnvId,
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

                {pendingEscalations.map((esc, index) => {
                  const row = (
                    <View className="gap-2.5 px-4 py-3">
                      <Text textRole="body" className="text-foreground">
                        {esc.summary}
                      </Text>
                      <View className="flex-row gap-2">
                        <Button
                          label={gt`Approve`}
                          onPress={() =>
                            void resolveEscalation({
                              environmentId: targetEnvId,
                              input: { id: esc.id, decision: "approve" },
                            })
                          }
                          size="compact"
                          tone="primary"
                        />
                        <Button
                          label={gt`Reject`}
                          onPress={() =>
                            void resolveEscalation({
                              environmentId: targetEnvId,
                              input: { id: esc.id, decision: "reject" },
                            })
                          }
                          size="compact"
                          tone="secondary"
                        />
                      </View>
                    </View>
                  );
                  return index > 0 || pendingPairings.length > 0 ? (
                    <Separated key={esc.id}>{row}</Separated>
                  ) : (
                    <View key={esc.id}>{row}</View>
                  );
                })}
              </ListSection>
            ) : null}

            <ListSection
              title={targetEnv ? `${gt`Bots`} · ${targetEnv.label}` : gt`Bots`}
              footer={gt`Persistent assistants with their own workspace (SOUL.md, MEMORY.md) that chat in T3 Bot or IM channels.`}
            >
              {profiles.map((profile, index) => {
                const botChannels = channels.filter((ch) => ch.botId === profile.id);
                const onlineCount = botChannels.filter(
                  (ch) => statuses.get(ch.id)?.state === "connected",
                ).length;
                const channelDetail =
                  botChannels.length === 0
                    ? gt`App only`
                    : gt`${{ online: onlineCount }}/${{ total: botChannels.length }} online`;
                const row = (
                  <ListRow
                    leading={<BotAvatar avatar={profile.avatar} size={28} />}
                    label={profile.name}
                    description={`${formatBotModelSummary(profile, providers)} · ${runtimeModeCompactLabel(gt, profile.maxRuntimeMode)}`}
                    detail={channelDetail}
                    onPress={() => setBotSheet({ open: true, profile })}
                  />
                );
                return index > 0 ? (
                  <Separated key={profile.id}>{row}</Separated>
                ) : (
                  <View key={profile.id}>{row}</View>
                );
              })}

              {profiles.length > 0 ? (
                <Separated>
                  <ListActionRow
                    icon="plus"
                    label={gt`New bot`}
                    onPress={() => setBotSheet({ open: true, profile: null })}
                  />
                </Separated>
              ) : (
                <ListActionRow
                  icon="plus"
                  label={gt`New bot`}
                  onPress={() => setBotSheet({ open: true, profile: null })}
                />
              )}
            </ListSection>

            {profiles.length > 0 ? (
              <ListSection
                title={gt`Channels`}
                footer={gt`Connect Feishu / Lark or Telegram to chat with your bots outside the app.`}
              >
                {channels.map((ch, index) => {
                  const st = statuses.get(ch.id);
                  const botName = profileNameById.get(ch.botId) ?? "";
                  const pluginName = ch.config.kind === "telegram" ? "Telegram" : gt`Feishu / Lark`;
                  const descParts = [botName, pluginName].filter((s) => s.length > 0);
                  const row = (
                    <ListRow
                      icon="bubble.left.and.bubble.right"
                      label={ch.name}
                      description={
                        st?.lastError
                          ? `${descParts.join(" · ")} · ${st.lastError}`
                          : descParts.join(" · ")
                      }
                      detail={channelStatusLabel(gt, st?.state)}
                      onPress={() => setChannelSheet({ open: true, channel: ch })}
                    />
                  );
                  return index > 0 ? (
                    <Separated key={ch.id}>{row}</Separated>
                  ) : (
                    <View key={ch.id}>{row}</View>
                  );
                })}

                {channels.length > 0 ? (
                  <Separated>
                    <ListActionRow
                      icon="plus"
                      label={gt`Add channel`}
                      onPress={() => setChannelSheet({ open: true, channel: null })}
                    />
                  </Separated>
                ) : (
                  <ListActionRow
                    icon="plus"
                    label={gt`Add channel`}
                    onPress={() => setChannelSheet({ open: true, channel: null })}
                  />
                )}
              </ListSection>
            ) : null}
          </>
        )}
      </ScrollView>

      {botSheet.open && targetEnvId !== null ? (
        <BotEditorSheet
          environmentId={targetEnvId}
          environmentLabel={targetEnv?.label}
          key={botSheet.profile?.id ?? "new-bot"}
          onClose={() => setBotSheet({ open: false })}
          onOpenChat={(profile) => void handleOpenBot(profile)}
          profile={botSheet.profile}
        />
      ) : null}

      {channelSheet.open && targetEnvId !== null && profiles.length > 0 ? (
        <ChannelEditorSheet
          channel={channelSheet.channel}
          environmentId={targetEnvId}
          key={channelSheet.channel?.id ?? "new-channel"}
          onClose={() => setChannelSheet({ open: false })}
          profiles={profiles}
        />
      ) : null}
    </SettingsScreen>
  );
}
