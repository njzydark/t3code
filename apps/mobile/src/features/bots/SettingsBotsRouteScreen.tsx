import { useAtomValue } from "@effect/atom-react";
import { botReasoningControls } from "@t3tools/client-runtime/model-traits";
import type { ScopedBotProfile } from "@t3tools/client-runtime/state/bots";
import type {
  BotChannel,
  BotChannelStatus,
  BotProfile,
  EnvironmentId,
  ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react-native";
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
import { resolveProviderOptionDescriptors } from "../../lib/providerOptions";
import { botClients } from "../../state/bots";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { BotAvatar } from "./BotAvatar";
import { BotEditorSheet } from "./BotEditorSheet";
import { botRuntimeModeLabel } from "./useBotModel";
import { ChannelEditorSheet } from "./ChannelEditorSheet";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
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
  m: ReturnType<typeof useMessages>,
): string {
  const provider = providers.find(
    (entry) => entry.instanceId === profile.defaultModelSelection.instanceId,
  );
  const model = provider?.models.find(
    (entry) => entry.slug === profile.defaultModelSelection.model,
  );
  const providerName = provider?.displayName ?? profile.defaultModelSelection.instanceId;
  const modelName = model?.name ?? profile.defaultModelSelection.model;
  const controls = botReasoningControls(
    resolveProviderOptionDescriptors({
      capabilities: model?.capabilities,
      selections: profile.defaultModelSelection.options,
    }),
    profile.defaultModelSelection,
    m,
  );
  return [providerName, modelName, ...controls.map((control) => control.value)].join(" · ");
}

function BotProfileSettingsRow({
  entry,
  hostLabel,
  onPress,
}: {
  readonly entry: ScopedBotProfile;
  readonly hostLabel?: string | undefined;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(entry.environmentId)) ?? EMPTY_PROVIDERS;
  const onlineCount = entry.channels.filter((ch) => ch.status?.state === "connected").length;
  const channelDetail =
    entry.channels.length === 0
      ? gt`App only`
      : gt`${{ online: onlineCount }}/${{ total: entry.channels.length }} online`;
  const modelAndMode = `${formatBotModelSummary(entry.profile, providers, useMessages())} · ${botRuntimeModeLabel(gt, entry.profile.maxRuntimeMode)}`;
  const description = hostLabel ? `${hostLabel} · ${modelAndMode}` : modelAndMode;

  return (
    <ListRow
      leading={<BotAvatar avatar={entry.profile.avatar} size={28} />}
      label={entry.profile.name}
      description={description}
      detail={channelDetail}
      onPress={onPress}
    />
  );
}

export function SettingsBotsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { availableTargets, selectedTargets } = useSettingsEnvironmentFilter();
  const selectDetail = useSelectWorkspaceDetail();

  const aggregated = useAtomValue(botClients.aggregated);

  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });

  const [botSheet, setBotSheet] = useState<
    | { readonly open: false }
    | {
        readonly open: true;
        readonly environmentId: EnvironmentId;
        readonly profile: BotProfile | null;
      }
  >({ open: false });
  const [channelSheet, setChannelSheet] = useState<
    | { readonly open: false }
    | {
        readonly open: true;
        readonly environmentId: EnvironmentId;
        readonly channel: BotChannel | null;
      }
  >({ open: false });

  const selectedEnvIds = new Set(selectedTargets.map((target) => target.environmentId));
  const envLabelById = new Map<EnvironmentId, string>(
    availableTargets.map((target) => [target.environmentId, target.label] as const),
  );
  const showHostLabel = selectedTargets.length > 1;
  const defaultTargetEnv = selectedTargets[0] ?? availableTargets[0] ?? null;

  const visibleBots = aggregated.bots.filter((entry) => selectedEnvIds.has(entry.environmentId));
  const visibleChannels = visibleBots.flatMap((entry) =>
    entry.channels.map((ch) => ({
      environmentId: entry.environmentId,
      botName: entry.profile.name,
      channel: ch.channel,
      status: ch.status,
    })),
  );
  const pendingPairings = aggregated.pendingPairings.filter((item) =>
    selectedEnvIds.has(item.environmentId),
  );
  const pendingEscalations = aggregated.pendingEscalations.filter((item) =>
    selectedEnvIds.has(item.environmentId),
  );

  const hostOptions = availableTargets.map((target) => ({
    environmentId: target.environmentId,
    label: target.label,
  }));
  const channelBotChoices = visibleBots.map((entry) => ({
    environmentId: entry.environmentId,
    environmentLabel: envLabelById.get(entry.environmentId),
    profile: entry.profile,
  }));

  async function handleOpenBot(environmentId: EnvironmentId, profile: BotProfile) {
    const res = await openMainThread({ environmentId, input: { botId: profile.id } });
    if (res._tag === "Success") {
      selectDetail({
        name: "Thread",
        params: { environmentId, threadId: res.value.threadId },
      });
    }
  }

  const botsSectionTitle =
    selectedTargets.length === 1 && selectedTargets[0]
      ? `${gt`Bots`} · ${selectedTargets[0].label}`
      : gt`Bots`;

  return (
    <SettingsScreen title={gt`Bots & channels`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {defaultTargetEnv === null ? (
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
                {pendingPairings.map(({ environmentId, pairing, channelName }, index) => {
                  const hostLabel = showHostLabel ? envLabelById.get(environmentId) : undefined;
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
                          {hostLabel ? ` · ${hostLabel}` : ""}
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
                    <Separated key={`${environmentId}:${pairing.id}`}>{row}</Separated>
                  ) : (
                    <View key={`${environmentId}:${pairing.id}`}>{row}</View>
                  );
                })}

                {pendingEscalations.map(({ environmentId, escalation, botName }, index) => {
                  const hostLabel = showHostLabel ? envLabelById.get(environmentId) : undefined;
                  const row = (
                    <View className="gap-2.5 px-4 py-3">
                      <View className="gap-0.5">
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {hostLabel ? `${botName} · ${hostLabel}` : botName}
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
                  return index > 0 || pendingPairings.length > 0 ? (
                    <Separated key={`${environmentId}:${escalation.id}`}>{row}</Separated>
                  ) : (
                    <View key={`${environmentId}:${escalation.id}`}>{row}</View>
                  );
                })}
              </ListSection>
            ) : null}

            <ListSection
              title={botsSectionTitle}
              footer={gt`Persistent assistants with their own workspace (SOUL.md, MEMORY.md) that chat in T3 Bot or IM channels.`}
            >
              {visibleBots.map((entry, index) => {
                const row = (
                  <BotProfileSettingsRow
                    entry={entry}
                    hostLabel={showHostLabel ? envLabelById.get(entry.environmentId) : undefined}
                    onPress={() =>
                      setBotSheet({
                        open: true,
                        environmentId: entry.environmentId,
                        profile: entry.profile,
                      })
                    }
                  />
                );
                return index > 0 ? (
                  <Separated key={`${entry.environmentId}:${entry.profile.id}`}>{row}</Separated>
                ) : (
                  <View key={`${entry.environmentId}:${entry.profile.id}`}>{row}</View>
                );
              })}

              {visibleBots.length > 0 ? (
                <Separated>
                  <ListActionRow
                    icon="plus"
                    label={gt`New bot`}
                    onPress={() =>
                      setBotSheet({
                        open: true,
                        environmentId: defaultTargetEnv.environmentId,
                        profile: null,
                      })
                    }
                  />
                </Separated>
              ) : (
                <ListActionRow
                  icon="plus"
                  label={gt`New bot`}
                  onPress={() =>
                    setBotSheet({
                      open: true,
                      environmentId: defaultTargetEnv.environmentId,
                      profile: null,
                    })
                  }
                />
              )}
            </ListSection>

            {visibleBots.length > 0 ? (
              <ListSection
                title={gt`Channels`}
                footer={gt`Connect Feishu / Lark or Telegram to chat with your bots outside the app.`}
              >
                {visibleChannels.map(({ environmentId, botName, channel, status }, index) => {
                  const pluginName =
                    channel.config.kind === "telegram" ? "Telegram" : gt`Feishu / Lark`;
                  const hostLabel = showHostLabel ? envLabelById.get(environmentId) : undefined;
                  const descParts = [botName, hostLabel, pluginName].filter(
                    (s): s is string => typeof s === "string" && s.length > 0,
                  );
                  const row = (
                    <ListRow
                      icon="bubble.left.and.bubble.right"
                      label={channel.name}
                      description={
                        status?.lastError
                          ? `${descParts.join(" · ")} · ${status.lastError}`
                          : descParts.join(" · ")
                      }
                      detail={channelStatusLabel(gt, status?.state)}
                      onPress={() =>
                        setChannelSheet({
                          open: true,
                          environmentId,
                          channel,
                        })
                      }
                    />
                  );
                  return index > 0 ? (
                    <Separated key={`${environmentId}:${channel.id}`}>{row}</Separated>
                  ) : (
                    <View key={`${environmentId}:${channel.id}`}>{row}</View>
                  );
                })}

                {visibleChannels.length > 0 ? (
                  <Separated>
                    <ListActionRow
                      icon="plus"
                      label={gt`Add channel`}
                      onPress={() =>
                        setChannelSheet({
                          open: true,
                          environmentId: visibleBots[0]!.environmentId,
                          channel: null,
                        })
                      }
                    />
                  </Separated>
                ) : (
                  <ListActionRow
                    icon="plus"
                    label={gt`Add channel`}
                    onPress={() =>
                      setChannelSheet({
                        open: true,
                        environmentId: visibleBots[0]!.environmentId,
                        channel: null,
                      })
                    }
                  />
                )}
              </ListSection>
            ) : null}
          </>
        )}
      </ScrollView>

      {botSheet.open ? (
        <BotEditorSheet
          availableEnvironments={hostOptions}
          environmentId={botSheet.environmentId}
          environmentLabel={envLabelById.get(botSheet.environmentId)}
          key={`${botSheet.environmentId}:${botSheet.profile?.id ?? "new-bot"}`}
          onClose={() => setBotSheet({ open: false })}
          onOpenChat={(envId, profile) => void handleOpenBot(envId, profile)}
          profile={botSheet.profile}
        />
      ) : null}

      {channelSheet.open && channelBotChoices.length > 0 ? (
        <ChannelEditorSheet
          botChoices={channelBotChoices}
          channel={channelSheet.channel}
          environmentId={channelSheet.environmentId}
          key={`${channelSheet.environmentId}:${channelSheet.channel?.id ?? "new-channel"}`}
          onClose={() => setChannelSheet({ open: false })}
        />
      ) : null}
    </SettingsScreen>
  );
}
