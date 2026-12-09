import { useAtomValue } from "@effect/atom-react";
import {
  BOT_WINKFOLD_PALETTES,
  BOT_WINKFOLD_SHAPES,
  BOT_WINKFOLD_VARIANTS,
  toEditableWinkfoldAvatar,
} from "@t3tools/client-runtime/bot-avatar";
import {
  type BotChannel,
  type BotId,
  type BotProfile,
  type BotWinkfoldAvatar,
  type EnvironmentId,
  ProviderInstanceId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { PALETTES } from "@winkfold/avatars/core";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { botClients } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { BotAvatar } from "./BotAvatar";

export function SettingsBotsRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const selectDetail = useSelectWorkspaceDetail();

  const targetEnvId: EnvironmentId | null = selectedTargets[0]?.environmentId ?? null;

  const snapshotResult = useAtomValue(
    botClients.snapshot({
      environmentId: targetEnvId ?? ("" as EnvironmentId),
      input: {},
    }),
  );

  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const upsertProfile = useAtomCommand(botClients.upsertProfile, { reportFailure: false });
  const deleteProfile = useAtomCommand(botClients.deleteProfile, { reportFailure: false });
  const upsertChannel = useAtomCommand(botClients.upsertChannel, { reportFailure: false });
  const deleteChannel = useAtomCommand(botClients.deleteChannel, { reportFailure: false });
  const setChannelEnabled = useAtomCommand(botClients.setChannelEnabled, { reportFailure: false });
  const testChannel = useAtomCommand(botClients.testChannel, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });

  const [editingBotId, setEditingBotId] = useState<BotId | null>(null);
  const [botName, setBotName] = useState("");
  const [avatar, setAvatar] = useState<BotWinkfoldAvatar>(() =>
    toEditableWinkfoldAvatar(undefined, "t3-bot"),
  );
  const [providerInstanceId, setProviderInstanceId] = useState("claude");
  const [modelSlug, setModelSlug] = useState("claude-sonnet-4-5");
  const [maxRuntimeMode, setMaxRuntimeMode] = useState<RuntimeMode>("auto-accept-edits");
  const [systemPromptPrefix, setSystemPromptPrefix] = useState("");
  const [skillPolicy, setSkillPolicy] = useState<"inherit" | "allowlist">("inherit");
  const [allowedSkillsText, setAllowedSkillsText] = useState("");

  const [feishuBotId, setFeishuBotId] = useState<BotId | null>(null);
  const [feishuName, setFeishuName] = useState("Feishu Bot");
  const [feishuAppId, setFeishuAppId] = useState("");
  const [feishuAppSecret, setFeishuAppSecret] = useState("");
  const [feishuDomain, setFeishuDomain] = useState<"feishu" | "lark">("feishu");
  const [feishuGroupRequireMention, setFeishuGroupRequireMention] = useState(true);
  const [channelKind, setChannelKind] = useState<"feishu" | "telegram">("feishu");
  const [telegramName, setTelegramName] = useState("Telegram Bot");
  const [telegramToken, setTelegramToken] = useState("");
  const [telegramUsername, setTelegramUsername] = useState("");

  const [notice, setNotice] = useState<string | null>(null);

  const snapshot =
    targetEnvId !== null && AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const profiles = snapshot?.profiles ?? [];
  const channels = snapshot?.channels ?? [];
  const statuses = new Map((snapshot?.statuses ?? []).map((s) => [s.channelId, s] as const));
  const pendingPairings = snapshot?.pendingPairings ?? [];
  const pendingEscalations = snapshot?.pendingEscalations ?? [];

  function loadBotIntoForm(profile: BotProfile) {
    setEditingBotId(profile.id);
    setBotName(profile.name);
    setAvatar(toEditableWinkfoldAvatar(profile.avatar, profile.name));
    setProviderInstanceId(profile.defaultModelSelection.instanceId);
    setModelSlug(profile.defaultModelSelection.model);
    setMaxRuntimeMode(profile.maxRuntimeMode);
    setSystemPromptPrefix(profile.systemPromptPrefix ?? "");
    setSkillPolicy(profile.tools.skillPolicy);
    setAllowedSkillsText(profile.tools.allowedSkills.join(", "));
  }

  function resetBotForm() {
    setEditingBotId(null);
    setBotName("");
    setAvatar(toEditableWinkfoldAvatar(undefined, "t3-bot"));
    setSystemPromptPrefix("");
    setSkillPolicy("inherit");
    setAllowedSkillsText("");
  }

  async function handleOpenBot(botId: BotId) {
    if (!targetEnvId) return;
    const res = await openMainThread({ environmentId: targetEnvId, input: { botId } });
    if (res._tag === "Success") {
      selectDetail({
        name: "Thread",
        params: { environmentId: targetEnvId, threadId: res.value.threadId },
      });
    }
  }

  async function handleSaveBot() {
    if (!targetEnvId || !botName.trim()) return;
    const allowedSkills = allowedSkillsText
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const res = await upsertProfile({
      environmentId: targetEnvId,
      input: {
        ...(editingBotId ? { id: editingBotId } : {}),
        name: botName.trim(),
        avatar,
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make(providerInstanceId.trim() || "claude"),
          model: modelSlug.trim() || "claude-sonnet-4-5",
        },
        maxRuntimeMode,
        systemPromptPrefix: systemPromptPrefix.trim() || null,
        tools: {
          skillPolicy,
          allowedSkills,
          mcpServerOverrides: {},
        },
      },
    });
    if (res._tag === "Success") {
      setNotice(gt`Saved bot "${{ name: res.value.profile.name }}".`);
      resetBotForm();
    } else {
      setNotice(gt`Failed to save bot configuration.`);
    }
  }

  async function handleConnectFeishu() {
    const botId = feishuBotId ?? profiles[0]?.id ?? null;
    if (!targetEnvId || !botId || !feishuAppId.trim()) return;
    const res = await upsertChannel({
      environmentId: targetEnvId,
      input: {
        botId,
        name: feishuName.trim() || "Feishu Bot",
        enabled: true,
        config: {
          kind: "feishu",
          appId: feishuAppId.trim(),
          connectionMode: "long_connection",
          domain: feishuDomain,
          accessPolicy: "pairing_allowlist",
          allowedUserIds: [],
          allowedChatIds: [],
          groupRequireMention: feishuGroupRequireMention,
          groupMaxRuntimeMode: "approval-required",
          groupContextMessages: 15,
          groupApprovalRouting: "owner_dm",
          enableVoiceTranscription: true,
          mirrorClientTurns: true,
          busyMessageMode: "queue",
          hasAppSecret: feishuAppSecret.trim().length > 0,
          hasEncryptKey: false,
        },
        ...(feishuAppSecret.trim() ? { feishuSecrets: { appSecret: feishuAppSecret.trim() } } : {}),
      },
    });
    if (res._tag === "Success") {
      setFeishuAppSecret("");
      setNotice(gt`Saved Feishu channel "${{ name: res.value.channel.name }}".`);
    } else {
      setNotice(gt`Failed to save Feishu channel.`);
    }
  }

  async function handleConnectTelegram() {
    const botId = feishuBotId ?? profiles[0]?.id ?? null;
    if (!targetEnvId || !botId || !telegramToken.trim()) return;
    const res = await upsertChannel({
      environmentId: targetEnvId,
      input: {
        botId,
        name: telegramName.trim() || "Telegram Bot",
        enabled: true,
        config: {
          kind: "telegram",
          botUsername: telegramUsername.trim().replace(/^@/u, "") || null,
          apiBaseUrl: null,
          accessPolicy: "pairing_allowlist",
          allowedUserIds: [],
          allowedChatIds: [],
          groupRequireMention: feishuGroupRequireMention,
          groupMaxRuntimeMode: "approval-required",
          groupApprovalRouting: "owner_dm",
          mirrorClientTurns: true,
          busyMessageMode: "queue",
          hasBotToken: true,
        },
        telegramSecrets: { botToken: telegramToken.trim() },
      },
    });
    if (res._tag === "Success") {
      setTelegramToken("");
      setNotice(gt`Saved Telegram channel "${{ name: res.value.channel.name }}".`);
    } else {
      setNotice(gt`Failed to save Telegram channel.`);
    }
  }

  async function handleTestChannel(channel: BotChannel) {
    if (!targetEnvId) return;
    const res = await testChannel({ environmentId: targetEnvId, input: { id: channel.id } });
    if (res._tag === "Success") {
      setNotice(`${channel.name}: ${res.value.detail}`);
    } else {
      setNotice(gt`Connection test failed.`);
    }
  }

  const previewAvatar: BotWinkfoldAvatar = avatar;

  return (
    <SettingsScreen title={gt`Bots & channels`} menus={[environmentMenu]}>
      <ScrollView contentContainerClassName="gap-5 px-4 pb-10 pt-2">
        {targetEnvId === null ? (
          <View className="rounded-2xl bg-surface p-4">
            <Text className="text-foreground-muted">
              <T>Connect to an environment to manage bots and Feishu channels.</T>
            </Text>
          </View>
        ) : (
          <>
            {notice ? (
              <View className="flex-row items-center justify-between gap-2 rounded-xl bg-surface p-3">
                <Text className="min-w-0 flex-1 text-foreground">{notice}</Text>
                <Button
                  label={gt`Dismiss`}
                  onPress={() => setNotice(null)}
                  size="compact"
                  tone="text"
                />
              </View>
            ) : null}

            {pendingPairings.length > 0 ? (
              <SettingsSection title={gt`Pending pairing approvals`}>
                <View className="gap-2 p-3">
                  {pendingPairings.map((pairing) => (
                    <View className="gap-2 rounded-xl border border-border p-3" key={pairing.id}>
                      <Text className="font-t3-medium text-foreground">
                        {pairing.displayName ?? pairing.externalId}
                      </Text>
                      <Text textRole="footnote" className="text-foreground-muted">
                        <T>
                          Code <Var>{pairing.code}</Var> · <Var>{pairing.targetKind}</Var> ·{" "}
                          <Var>{pairing.externalId}</Var>
                        </T>
                      </Text>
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
                  ))}
                </View>
              </SettingsSection>
            ) : null}

            {pendingEscalations.length > 0 ? (
              <SettingsSection title={gt`Pending task authorizations`}>
                <View className="gap-2 p-3">
                  {pendingEscalations.map((esc) => (
                    <View className="gap-2 rounded-xl border border-border p-3" key={esc.id}>
                      <Text className="text-foreground">{esc.summary}</Text>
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
                  ))}
                </View>
              </SettingsSection>
            ) : null}

            <SettingsSection title={gt`Bots`}>
              <View className="gap-3 p-3">
                {profiles.map((profile) => (
                  <View className="gap-2 rounded-xl border border-border p-3" key={profile.id}>
                    <View className="flex-row items-center gap-3">
                      <BotAvatar avatar={profile.avatar} size={36} />
                      <View className="min-w-0 flex-1">
                        <Text className="font-t3-medium text-foreground">{profile.name}</Text>
                        <Text textRole="footnote" className="text-foreground-muted">
                          {`${profile.defaultModelSelection.instanceId}/${profile.defaultModelSelection.model} · ${profile.maxRuntimeMode}`}
                        </Text>
                      </View>
                    </View>
                    <View className="flex-row flex-wrap gap-2">
                      <Button
                        label={gt`Open chat`}
                        onPress={() => void handleOpenBot(profile.id)}
                        size="compact"
                        tone="primary"
                      />
                      <Button
                        label={gt`Edit`}
                        onPress={() => loadBotIntoForm(profile)}
                        size="compact"
                        tone="secondary"
                      />
                      <Button
                        label={gt`Delete`}
                        onPress={() =>
                          void deleteProfile({
                            environmentId: targetEnvId,
                            input: { id: profile.id },
                          })
                        }
                        size="compact"
                        tone="danger"
                      />
                    </View>
                  </View>
                ))}

                <View className="gap-3 rounded-xl border border-border p-3">
                  <View className="flex-row items-center gap-3">
                    <Pressable
                      accessibilityLabel={gt`Randomize avatar`}
                      onPress={() =>
                        setAvatar({
                          ...avatar,
                          avatarId: null,
                          seed: `${botName.trim() || "bot"}-${Math.random().toString(36).slice(2, 8)}`,
                        })
                      }
                    >
                      <BotAvatar avatar={previewAvatar} size={44} />
                    </Pressable>
                    <TextInput
                      className="min-w-0 flex-1 rounded-lg border border-border px-3 py-2 text-foreground"
                      onChangeText={setBotName}
                      placeholder={gt`Bot name (e.g. Oncall Assistant)`}
                      value={botName}
                    />
                  </View>

                  <View className="flex-row flex-wrap gap-1.5">
                    {BOT_WINKFOLD_VARIANTS.map((variant) => (
                      <Pressable
                        className={`rounded-full px-2.5 py-1 ${
                          avatar.variant === variant ? "bg-primary" : "bg-subtle"
                        }`}
                        key={variant}
                        onPress={() => setAvatar({ ...avatar, variant, avatarId: null })}
                      >
                        <Text
                          textRole="footnote"
                          className={
                            avatar.variant === variant
                              ? "text-primary-foreground"
                              : "text-foreground"
                          }
                        >
                          {variant}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  <View className="flex-row flex-wrap gap-1.5">
                    {BOT_WINKFOLD_SHAPES.map((shape) => (
                      <Pressable
                        className={`rounded-full px-2.5 py-1 ${
                          avatar.shape === shape ? "bg-primary" : "bg-subtle"
                        }`}
                        key={shape}
                        onPress={() => setAvatar({ ...avatar, shape })}
                      >
                        <Text
                          textRole="footnote"
                          className={
                            avatar.shape === shape ? "text-primary-foreground" : "text-foreground"
                          }
                        >
                          {shape}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  <View className="flex-row flex-wrap items-center gap-2">
                    <Pressable
                      className={`rounded-full px-2.5 py-1 ${
                        avatar.palette === null ? "bg-primary" : "bg-subtle"
                      }`}
                      onPress={() => setAvatar({ ...avatar, palette: null })}
                    >
                      <Text
                        textRole="footnote"
                        className={
                          avatar.palette === null ? "text-primary-foreground" : "text-foreground"
                        }
                      >
                        {gt`Default`}
                      </Text>
                    </Pressable>
                    {BOT_WINKFOLD_PALETTES.map((paletteName) => (
                      <Pressable
                        accessibilityLabel={paletteName}
                        className={`size-6 rounded-full border-2 ${
                          avatar.palette === paletteName
                            ? "border-foreground"
                            : "border-transparent"
                        }`}
                        key={paletteName}
                        onPress={() => setAvatar({ ...avatar, palette: paletteName })}
                        style={{ backgroundColor: PALETTES[paletteName][0] }}
                      />
                    ))}
                  </View>

                  <TextInput
                    className="rounded-lg border border-border px-3 py-2 text-foreground"
                    onChangeText={setProviderInstanceId}
                    placeholder={gt`Provider instance (e.g. claude)`}
                    value={providerInstanceId}
                  />
                  <TextInput
                    className="rounded-lg border border-border px-3 py-2 text-foreground"
                    onChangeText={setModelSlug}
                    placeholder={gt`Model slug`}
                    value={modelSlug}
                  />

                  <View className="flex-row flex-wrap gap-1.5">
                    {(["approval-required", "auto-accept-edits", "full-access"] as const).map(
                      (mode) => (
                        <Pressable
                          className={`rounded-full px-3 py-1 ${
                            maxRuntimeMode === mode ? "bg-primary" : "bg-subtle"
                          }`}
                          key={mode}
                          onPress={() => setMaxRuntimeMode(mode)}
                        >
                          <Text
                            textRole="footnote"
                            className={
                              maxRuntimeMode === mode
                                ? "text-primary-foreground"
                                : "text-foreground"
                            }
                          >
                            {mode === "approval-required"
                              ? gt`Approval`
                              : mode === "auto-accept-edits"
                                ? gt`Auto`
                                : gt`Full`}
                          </Text>
                        </Pressable>
                      ),
                    )}
                  </View>

                  <TextInput
                    className="rounded-lg border border-border px-3 py-2 text-foreground"
                    multiline
                    onChangeText={setSystemPromptPrefix}
                    placeholder={gt`Optional role instructions or playbook prefix...`}
                    value={systemPromptPrefix}
                  />

                  <View className="flex-row items-center gap-2">
                    <Pressable
                      className={`rounded-full px-3 py-1 ${
                        skillPolicy === "inherit" ? "bg-primary" : "bg-subtle"
                      }`}
                      onPress={() => setSkillPolicy("inherit")}
                    >
                      <Text
                        textRole="footnote"
                        className={
                          skillPolicy === "inherit" ? "text-primary-foreground" : "text-foreground"
                        }
                      >
                        <T>Inherit all skills</T>
                      </Text>
                    </Pressable>
                    <Pressable
                      className={`rounded-full px-3 py-1 ${
                        skillPolicy === "allowlist" ? "bg-primary" : "bg-subtle"
                      }`}
                      onPress={() => setSkillPolicy("allowlist")}
                    >
                      <Text
                        textRole="footnote"
                        className={
                          skillPolicy === "allowlist"
                            ? "text-primary-foreground"
                            : "text-foreground"
                        }
                      >
                        <T>Allowlist only</T>
                      </Text>
                    </Pressable>
                  </View>

                  {skillPolicy === "allowlist" ? (
                    <TextInput
                      className="rounded-lg border border-border px-3 py-2 text-foreground"
                      onChangeText={setAllowedSkillsText}
                      placeholder={gt`Allowed skill names, comma-separated`}
                      value={allowedSkillsText}
                    />
                  ) : null}

                  <View className="flex-row gap-2">
                    {editingBotId ? (
                      <Button
                        label={gt`Cancel`}
                        onPress={resetBotForm}
                        size="compact"
                        tone="secondary"
                      />
                    ) : null}
                    <Button
                      disabled={!botName.trim()}
                      label={editingBotId ? gt`Update bot` : gt`Create bot`}
                      onPress={() => void handleSaveBot()}
                      size="compact"
                      tone="primary"
                    />
                  </View>
                </View>
              </View>
            </SettingsSection>

            <SettingsSection title={gt`Feishu channels`}>
              <View className="gap-3 p-3">
                {channels.map((ch) => {
                  const st = statuses.get(ch.id);
                  return (
                    <View className="gap-2 rounded-xl border border-border p-3" key={ch.id}>
                      <View className="flex-row items-center justify-between gap-2">
                        <View className="min-w-0 flex-1">
                          <Text className="font-t3-medium text-foreground">{ch.name}</Text>
                          <Text textRole="footnote" className="text-foreground-muted">
                            {`${st?.state ?? (ch.enabled ? "connecting" : "disabled")}${
                              ch.config.kind === "feishu" ? ` · ${ch.config.appId}` : ""
                            }`}
                          </Text>
                        </View>
                        <ThemedSwitch
                          onValueChange={(enabled) =>
                            void setChannelEnabled({
                              environmentId: targetEnvId,
                              input: { id: ch.id, enabled },
                            })
                          }
                          value={ch.enabled}
                        />
                      </View>
                      <View className="flex-row gap-2">
                        <Button
                          label={gt`Test`}
                          onPress={() => void handleTestChannel(ch)}
                          size="compact"
                          tone="secondary"
                        />
                        <Button
                          label={gt`Delete`}
                          onPress={() =>
                            void deleteChannel({
                              environmentId: targetEnvId,
                              input: { id: ch.id },
                            })
                          }
                          size="compact"
                          tone="danger"
                        />
                      </View>
                    </View>
                  );
                })}

                {profiles.length > 0 ? (
                  <View className="gap-2.5 rounded-xl border border-border p-3">
                    <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                      <T>Connect channel</T>
                    </Text>
                    {profiles.length > 1 ? (
                      <View className="flex-row flex-wrap gap-1.5">
                        {profiles.map((p) => {
                          const selected = (feishuBotId ?? profiles[0]?.id) === p.id;
                          return (
                            <Pressable
                              className={`rounded-full px-3 py-1 ${
                                selected ? "bg-primary" : "bg-subtle"
                              }`}
                              key={p.id}
                              onPress={() => setFeishuBotId(p.id)}
                            >
                              <Text
                                textRole="footnote"
                                className={selected ? "text-primary-foreground" : "text-foreground"}
                              >
                                {p.name}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : null}
                    <View className="flex-row gap-2">
                      <Pressable
                        className={`rounded-full px-3 py-1 ${
                          channelKind === "feishu" ? "bg-primary" : "bg-subtle"
                        }`}
                        onPress={() => setChannelKind("feishu")}
                      >
                        <Text
                          textRole="footnote"
                          className={
                            channelKind === "feishu" ? "text-primary-foreground" : "text-foreground"
                          }
                        >
                          <T>Feishu / Lark</T>
                        </Text>
                      </Pressable>
                      <Pressable
                        className={`rounded-full px-3 py-1 ${
                          channelKind === "telegram" ? "bg-primary" : "bg-subtle"
                        }`}
                        onPress={() => setChannelKind("telegram")}
                      >
                        <Text
                          textRole="footnote"
                          className={
                            channelKind === "telegram"
                              ? "text-primary-foreground"
                              : "text-foreground"
                          }
                        >
                          <T>Telegram</T>
                        </Text>
                      </Pressable>
                    </View>
                    {channelKind === "telegram" ? (
                      <>
                        <TextInput
                          className="rounded-lg border border-border px-3 py-2 text-foreground"
                          onChangeText={setTelegramName}
                          placeholder={gt`Telegram channel label`}
                          value={telegramName}
                        />
                        <TextInput
                          className="rounded-lg border border-border px-3 py-2 text-foreground"
                          onChangeText={setTelegramToken}
                          placeholder={gt`Telegram Bot Token (from @BotFather)`}
                          secureTextEntry
                          value={telegramToken}
                        />
                        <TextInput
                          className="rounded-lg border border-border px-3 py-2 text-foreground"
                          onChangeText={setTelegramUsername}
                          placeholder={gt`Bot username (optional)`}
                          value={telegramUsername}
                        />
                        <Button
                          disabled={!telegramToken.trim()}
                          label={gt`Connect Telegram Bot`}
                          onPress={() => void handleConnectTelegram()}
                          size="compact"
                          tone="primary"
                        />
                      </>
                    ) : (
                      <>
                        <TextInput
                          className="rounded-lg border border-border px-3 py-2 text-foreground"
                          onChangeText={setFeishuName}
                          placeholder={gt`Channel label`}
                          value={feishuName}
                        />
                        <TextInput
                          className="rounded-lg border border-border px-3 py-2 text-foreground"
                          onChangeText={setFeishuAppId}
                          placeholder={gt`Feishu App ID (cli_...)`}
                          value={feishuAppId}
                        />
                        <TextInput
                          className="rounded-lg border border-border px-3 py-2 text-foreground"
                          onChangeText={setFeishuAppSecret}
                          placeholder={gt`Feishu App Secret`}
                          secureTextEntry
                          value={feishuAppSecret}
                        />
                        <View className="flex-row gap-2">
                          <Pressable
                            className={`rounded-full px-3 py-1 ${
                              feishuDomain === "feishu" ? "bg-primary" : "bg-subtle"
                            }`}
                            onPress={() => setFeishuDomain("feishu")}
                          >
                            <Text
                              textRole="footnote"
                              className={
                                feishuDomain === "feishu"
                                  ? "text-primary-foreground"
                                  : "text-foreground"
                              }
                            >
                              <T>Feishu (CN)</T>
                            </Text>
                          </Pressable>
                          <Pressable
                            className={`rounded-full px-3 py-1 ${
                              feishuDomain === "lark" ? "bg-primary" : "bg-subtle"
                            }`}
                            onPress={() => setFeishuDomain("lark")}
                          >
                            <Text
                              textRole="footnote"
                              className={
                                feishuDomain === "lark"
                                  ? "text-primary-foreground"
                                  : "text-foreground"
                              }
                            >
                              <T>Lark (Global)</T>
                            </Text>
                          </Pressable>
                        </View>
                        <View className="flex-row items-center justify-between">
                          <Text className="text-foreground">
                            <T>Require @mention in groups</T>
                          </Text>
                          <ThemedSwitch
                            onValueChange={setFeishuGroupRequireMention}
                            value={feishuGroupRequireMention}
                          />
                        </View>
                        <Button
                          disabled={!feishuAppId.trim() || !feishuAppSecret.trim()}
                          label={gt`Connect Feishu Bot`}
                          onPress={() => void handleConnectFeishu()}
                          size="compact"
                          tone="primary"
                        />
                      </>
                    )}
                  </View>
                ) : null}
              </View>
            </SettingsSection>
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
