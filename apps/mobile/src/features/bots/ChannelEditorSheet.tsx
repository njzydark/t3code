import type {
  BotChannel,
  BotChannelKind,
  BotId,
  BotProfile,
  EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { botClients } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
}

export interface ChannelEditorBotChoice {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string | undefined;
  readonly profile: BotProfile;
}

export interface ChannelEditorSheetProps {
  readonly environmentId: EnvironmentId;
  readonly botChoices: ReadonlyArray<ChannelEditorBotChoice>;
  readonly channel: BotChannel | null;
  readonly onClose: () => void;
}

export function ChannelEditorSheet({
  environmentId,
  botChoices,
  channel,
  onClose,
}: ChannelEditorSheetProps) {
  const gt = useGT();
  const upsertChannel = useAtomCommand(botClients.upsertChannel, { reportFailure: false });
  const deleteChannel = useAtomCommand(botClients.deleteChannel, { reportFailure: false });
  const setChannelEnabled = useAtomCommand(botClients.setChannelEnabled, { reportFailure: false });
  const testChannel = useAtomCommand(botClients.testChannel, { reportFailure: false });

  const initialKind: BotChannelKind = channel?.kind ?? "feishu";
  const initialFeishu = channel?.config.kind === "feishu" ? channel.config : null;
  const initialTelegram = channel?.config.kind === "telegram" ? channel.config : null;

  const initialChoice =
    (channel
      ? botChoices.find(
          (entry) => entry.environmentId === environmentId && entry.profile.id === channel.botId,
        )
      : undefined) ?? botChoices[0];
  const [kind, setKind] = useState<BotChannelKind>(initialKind);
  const [selectedBotKey, setSelectedBotKey] = useState<string>(
    initialChoice
      ? `${initialChoice.environmentId}::${initialChoice.profile.id}`
      : `${environmentId}::${channel?.botId ?? ("" as BotId)}`,
  );
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [name, setName] = useState(
    channel?.name ?? (initialKind === "telegram" ? "Telegram Bot" : "Feishu Bot"),
  );
  const [feishuAppId, setFeishuAppId] = useState(initialFeishu?.appId ?? "");
  const [feishuAppSecret, setFeishuAppSecret] = useState("");
  const [feishuDomain, setFeishuDomain] = useState<"feishu" | "lark">(
    initialFeishu?.domain ?? "feishu",
  );
  const [telegramToken, setTelegramToken] = useState("");
  const [telegramUsername, setTelegramUsername] = useState(initialTelegram?.botUsername ?? "");
  const [groupRequireMention, setGroupRequireMention] = useState(
    initialFeishu?.groupRequireMention ?? initialTelegram?.groupRequireMention ?? true,
  );

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    readonly tone: "info" | "error";
    readonly text: string;
  } | null>(null);

  const showHostMachine = new Set(botChoices.map((entry) => entry.environmentId)).size > 1;
  const selectedChoice =
    botChoices.find((entry) => `${entry.environmentId}::${entry.profile.id}` === selectedBotKey) ??
    initialChoice;
  const selectedBot = selectedChoice?.profile;
  const targetEnvironmentId = selectedChoice?.environmentId ?? environmentId;
  const selectedBotDetail = selectedChoice
    ? showHostMachine && selectedChoice.environmentLabel
      ? `${selectedChoice.profile.name} · ${selectedChoice.environmentLabel}`
      : selectedChoice.profile.name
    : "";

  const canSave =
    kind === "feishu"
      ? feishuAppId.trim().length > 0 && (channel !== null || feishuAppSecret.trim().length > 0)
      : channel !== null || telegramToken.trim().length > 0;

  async function handleSave() {
    if (!canSave || saving || !selectedBot) return;
    setSaving(true);
    setStatusMessage(null);

    const res =
      kind === "feishu"
        ? await upsertChannel({
            environmentId: targetEnvironmentId,
            input: {
              ...(channel ? { id: channel.id } : {}),
              botId: selectedBot.id,
              name: name.trim() || "Feishu Bot",
              enabled,
              config: {
                kind: "feishu",
                appId: feishuAppId.trim(),
                connectionMode: initialFeishu?.connectionMode ?? "long_connection",
                domain: feishuDomain,
                accessPolicy: initialFeishu?.accessPolicy ?? "pairing_allowlist",
                allowedUserIds: initialFeishu?.allowedUserIds ?? [],
                allowedChatIds: initialFeishu?.allowedChatIds ?? [],
                groupRequireMention,
                groupMaxRuntimeMode: initialFeishu?.groupMaxRuntimeMode ?? "approval-required",
                groupContextMessages: initialFeishu?.groupContextMessages ?? 15,
                groupApprovalRouting: initialFeishu?.groupApprovalRouting ?? "owner_dm",
                enableVoiceTranscription: initialFeishu?.enableVoiceTranscription ?? true,
                mirrorClientTurns: initialFeishu?.mirrorClientTurns ?? true,
                busyMessageMode: initialFeishu?.busyMessageMode ?? "queue",
                hasAppSecret:
                  feishuAppSecret.trim().length > 0 || (initialFeishu?.hasAppSecret ?? false),
                hasEncryptKey: initialFeishu?.hasEncryptKey ?? false,
              },
              ...(feishuAppSecret.trim().length > 0
                ? { feishuSecrets: { appSecret: feishuAppSecret.trim() } }
                : {}),
            },
          })
        : await upsertChannel({
            environmentId: targetEnvironmentId,
            input: {
              ...(channel ? { id: channel.id } : {}),
              botId: selectedBot.id,
              name: name.trim() || "Telegram Bot",
              enabled,
              config: {
                kind: "telegram",
                botUsername: telegramUsername.trim().replace(/^@/u, "") || null,
                apiBaseUrl: initialTelegram?.apiBaseUrl ?? null,
                accessPolicy: initialTelegram?.accessPolicy ?? "pairing_allowlist",
                allowedUserIds: initialTelegram?.allowedUserIds ?? [],
                allowedChatIds: initialTelegram?.allowedChatIds ?? [],
                groupRequireMention,
                groupMaxRuntimeMode: initialTelegram?.groupMaxRuntimeMode ?? "approval-required",
                groupApprovalRouting: initialTelegram?.groupApprovalRouting ?? "owner_dm",
                mirrorClientTurns: initialTelegram?.mirrorClientTurns ?? true,
                busyMessageMode: initialTelegram?.busyMessageMode ?? "queue",
                hasBotToken:
                  telegramToken.trim().length > 0 || (initialTelegram?.hasBotToken ?? false),
              },
              ...(telegramToken.trim().length > 0
                ? { telegramSecrets: { botToken: telegramToken.trim() } }
                : {}),
            },
          });

    setSaving(false);
    if (res._tag === "Success") {
      onClose();
    } else {
      setStatusMessage({ tone: "error", text: gt`Could not save channel.` });
    }
  }

  async function handleTest() {
    if (!channel || testing) return;
    setTesting(true);
    setStatusMessage(null);
    const res = await testChannel({ environmentId, input: { id: channel.id } });
    setTesting(false);
    if (res._tag === "Success") {
      setStatusMessage({
        tone: res.value.ok ? "info" : "error",
        text: res.value.detail,
      });
    } else {
      setStatusMessage({ tone: "error", text: gt`Connection test failed.` });
    }
  }

  function handleConfirmDelete() {
    if (!channel) return;
    Alert.alert(
      gt`Remove "${{ name: channel.name }}"?`,
      gt`Stored channel credentials will be removed.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove`,
          style: "destructive",
          onPress: () => {
            void deleteChannel({ environmentId, input: { id: channel.id } }).then((res) => {
              if (res._tag === "Success") onClose();
            });
          },
        },
      ],
    );
  }

  return (
    <Sheet
      dismissDisabled={saving}
      onClose={onClose}
      title={channel ? gt`Edit channel` : gt`Add channel`}
    >
      <SheetScrollView className="flex-1" contentContainerClassName="gap-5 px-4 pt-4">
        {statusMessage ? (
          <View
            className={`rounded-2xl px-4 py-3 ${
              statusMessage.tone === "error" ? "bg-danger/12" : "bg-grouped-card"
            }`}
          >
            <Text
              textRole="footnote"
              className={
                statusMessage.tone === "error" ? "text-danger-foreground" : "text-foreground"
              }
            >
              {statusMessage.text}
            </Text>
          </View>
        ) : null}

        <ListSection title={gt`Channel`}>
          {channel === null ? (
            <View className="px-4 py-3">
              <SegmentedControl<BotChannelKind>
                onSelect={(next) => {
                  setKind(next);
                  if (name === "Feishu Bot" || name === "Telegram Bot") {
                    setName(next === "telegram" ? "Telegram Bot" : "Feishu Bot");
                  }
                }}
                options={[
                  { value: "feishu", label: gt`Feishu / Lark` },
                  { value: "telegram", label: gt`Telegram` },
                ]}
                selected={kind}
                size="compact"
                variant="card"
              />
            </View>
          ) : null}

          {channel === null && botChoices.length > 1 ? (
            <Separated>
              <Menu
                actions={botChoices.map((entry) => {
                  const key = `${entry.environmentId}::${entry.profile.id}`;
                  return {
                    id: key,
                    title: entry.profile.name,
                    ...(showHostMachine && entry.environmentLabel
                      ? { subtitle: entry.environmentLabel }
                      : {}),
                    state: key === selectedBotKey ? ("on" as const) : ("off" as const),
                  };
                })}
                onPressAction={({ nativeEvent }) => setSelectedBotKey(nativeEvent.event)}
              >
                <ListRow label={gt`Bot`} detail={selectedBotDetail} onPress={() => {}} />
              </Menu>
            </Separated>
          ) : (
            <View className={channel === null ? "border-t border-border-subtle" : undefined}>
              <ListRow label={gt`Bot`} detail={selectedBotDetail} disabled onPress={() => {}} />
            </View>
          )}

          {channel !== null ? (
            <Separated>
              <ListToggleRow
                label={gt`Enabled`}
                onValueChange={(next) => {
                  setEnabled(next);
                  void setChannelEnabled({
                    environmentId,
                    input: { id: channel.id, enabled: next },
                  });
                }}
                value={enabled}
              />
            </Separated>
          ) : null}
        </ListSection>

        <ListSection title={gt`Credentials`}>
          <View className="gap-3 p-3.5">
            <AppTextInput
              editable={!saving}
              onChangeText={setName}
              placeholder={gt`Channel label`}
              value={name}
            />
            {kind === "feishu" ? (
              <>
                <AppTextInput
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!saving}
                  onChangeText={setFeishuAppId}
                  placeholder={gt`Feishu App ID (cli_...)`}
                  value={feishuAppId}
                />
                <SecretTextInput
                  accessibilityLabel={gt`Feishu App Secret`}
                  editable={!saving}
                  onChangeText={setFeishuAppSecret}
                  onSubmitEditing={() => void handleSave()}
                  placeholder={
                    channel ? gt`App Secret (leave blank to keep current)` : gt`Feishu App Secret`
                  }
                  value={feishuAppSecret}
                />
              </>
            ) : (
              <>
                <SecretTextInput
                  accessibilityLabel={gt`Telegram Bot Token`}
                  editable={!saving}
                  onChangeText={setTelegramToken}
                  onSubmitEditing={() => void handleSave()}
                  placeholder={
                    channel
                      ? gt`Bot Token (leave blank to keep current)`
                      : gt`Telegram Bot Token (from @BotFather)`
                  }
                  value={telegramToken}
                />
                <AppTextInput
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!saving}
                  onChangeText={setTelegramUsername}
                  placeholder={gt`Bot username (optional)`}
                  value={telegramUsername}
                />
              </>
            )}
          </View>
        </ListSection>

        <ListSection title={gt`Options`}>
          {kind === "feishu" ? (
            <View className="px-4 py-3">
              <SegmentedControl<"feishu" | "lark">
                onSelect={setFeishuDomain}
                options={[
                  { value: "feishu", label: gt`Feishu (CN)` },
                  { value: "lark", label: gt`Lark (Global)` },
                ]}
                selected={feishuDomain}
                size="compact"
                variant="card"
              />
            </View>
          ) : null}
          <View className={kind === "feishu" ? "border-t border-border-subtle" : undefined}>
            <ListToggleRow
              label={gt`Require @mention in groups`}
              onValueChange={setGroupRequireMention}
              value={groupRequireMention}
            />
          </View>
        </ListSection>

        <Button
          disabled={!canSave || saving}
          label={channel ? gt`Save changes` : gt`Connect channel`}
          loading={saving}
          onPress={() => void handleSave()}
          tone="primary"
        />

        {channel ? (
          <ListSection>
            <ListActionRow
              icon="bolt.circle"
              label={gt`Test connection`}
              loading={testing}
              onPress={() => void handleTest()}
            />
            <Separated>
              <ListActionRow
                icon="trash"
                label={gt`Remove channel`}
                onPress={handleConfirmDelete}
                tone="danger"
              />
            </Separated>
          </ListSection>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
