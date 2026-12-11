import { useAtomValue } from "@effect/atom-react";
import {
  BOT_WINKFOLD_SHAPES,
  BOT_WINKFOLD_VARIANTS,
  toEditableWinkfoldAvatar,
} from "@t3tools/client-runtime/bot-avatar";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BotChannel,
  type BotId,
  type BotProfile,
  type BotWinkfoldAvatar,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
import { botReasoningControls } from "@t3tools/client-runtime/model-traits";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { botClients } from "../../state/bots.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { openModelPickerForDraft } from "../modelPicker/ModelPicker.tsx";
import {
  buildModelOptions,
  findModelOption,
  optionDescriptors,
} from "../modelPicker/modelOptions.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { Note, SettingsPage, Switch } from "./controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

function alertFailure(title: string, result: AtomCommandResult<unknown, unknown>): void {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    void showAlert(title, String(squashAtomCommandFailure(result)));
  }
}

export function BotsScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <SettingsPage>
      {targets.length === 0 ? (
        <Note>{m(msg("Connect an environment to configure bots and Feishu channels."))}</Note>
      ) : null}
      {targets.map((target) => (
        <EnvironmentBots key={target.environmentId} target={target} />
      ))}
    </SettingsPage>
  );
}

function EnvironmentBots(props: { readonly target: SettingsTarget }) {
  const m = useMessages();
  const theme = useTheme();
  const environmentId: EnvironmentId = props.target.environmentId;
  const snapshotResult = useAtomValue(botClients.snapshot({ environmentId, input: {} }));
  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const profiles = snapshot?.profiles ?? [];
  const channels = snapshot?.channels ?? [];
  const rooms = snapshot?.rooms ?? [];
  const statuses = new Map((snapshot?.statuses ?? []).map((s) => [s.channelId, s] as const));
  const pendingPairings = snapshot?.pendingPairings ?? [];
  const pendingEscalations = snapshot?.pendingEscalations ?? [];

  const [editingBotId, setEditingBotId] = useState<BotId | null>(null);
  const [botName, setBotName] = useState("");
  const [avatarDraft, setAvatar] = useState<BotWinkfoldAvatar | null>(null);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const editing = profiles.find((profile) => profile.id === editingBotId);
  const avatar =
    avatarDraft ?? toEditableWinkfoldAvatar(editing?.avatar, editing?.name ?? "t3-bot");
  const projectId = editing?.workspaceProjectId ?? null;
  const [selection, setSelection] = useState<ModelSelection | null>(null);
  const models = buildModelOptions(config, selection, projectId);
  const model =
    selection ??
    models.find((option) => option.selection.instanceId !== "devReplay" && !option.isLegacy)
      ?.selection ??
    models[0]?.selection;
  const current = findModelOption(config, models, model ?? null);
  const controls = botReasoningControls(
    optionDescriptors(current, model ?? null),
    model ?? null,
    m,
  );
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

  const [formNonce, setFormNonce] = useState(0);
  const [feishuFormNonce, setFeishuFormNonce] = useState(0);

  function loadBotIntoForm(profile: BotProfile) {
    setEditingBotId(profile.id);
    setBotName(profile.name);
    setAvatar(null);
    setSelection(profile.defaultModelSelection);
    setMaxRuntimeMode(profile.maxRuntimeMode);
    setSystemPromptPrefix(profile.systemPromptPrefix ?? "");
    setSkillPolicy(profile.tools.skillPolicy);
    setAllowedSkillsText(profile.tools.allowedSkills.join(", "));
    setFormNonce((n) => n + 1);
  }

  function resetBotForm() {
    setEditingBotId(null);
    setSelection(null);
    setMaxRuntimeMode("auto-accept-edits");
    setBotName("");
    setAvatar(null);
    setSystemPromptPrefix("");
    setSkillPolicy("inherit");
    setAllowedSkillsText("");
    setFormNonce((n) => n + 1);
  }

  async function handleOpenBot(botId: BotId) {
    const res = await runAtomCommand(
      appAtomRegistry,
      botClients.openMainThread,
      { environmentId, input: { botId } },
      { reportFailure: false },
    );
    if (res._tag === "Success") {
      openAppLink({ kind: "thread", environmentId, threadId: res.value.threadId });
    } else {
      alertFailure(m(msg("Could not open bot chat")), res);
    }
  }

  async function handleSaveBot() {
    if (!botName.trim() || !model) return;
    const allowedSkills = allowedSkillsText
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const res = await runAtomCommand(
      appAtomRegistry,
      botClients.upsertProfile,
      {
        environmentId,
        input: {
          ...(editingBotId ? { id: editingBotId } : {}),
          name: botName.trim(),
          ...(!editingBotId || avatarDraft ? { avatar } : {}),
          defaultModelSelection: model,
          maxRuntimeMode,
          systemPromptPrefix: systemPromptPrefix.trim() || null,
          tools: {
            skillPolicy,
            allowedSkills,
            mcpServerOverrides: editing?.tools.mcpServerOverrides ?? {},
          },
        },
      },
      { reportFailure: false },
    );
    if (res._tag === "Success") {
      resetBotForm();
    } else {
      alertFailure(m(msg("Could not save bot")), res);
    }
  }

  async function handleConnectFeishu() {
    const botId = feishuBotId ?? profiles[0]?.id ?? null;
    if (!botId || !feishuAppId.trim()) return;
    const res = await runAtomCommand(
      appAtomRegistry,
      botClients.upsertChannel,
      {
        environmentId,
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
          ...(feishuAppSecret.trim()
            ? { feishuSecrets: { appSecret: feishuAppSecret.trim() } }
            : {}),
        },
      },
      { reportFailure: false },
    );
    if (res._tag === "Success") {
      setFeishuAppSecret("");
      setFeishuFormNonce((n) => n + 1);
    } else {
      alertFailure(m(msg("Could not connect Feishu channel")), res);
    }
  }

  async function handleTestChannel(channel: BotChannel) {
    const res = await runAtomCommand(
      appAtomRegistry,
      botClients.testChannel,
      { environmentId, input: { id: channel.id } },
      { reportFailure: false },
    );
    if (res._tag === "Success") {
      void showAlert(channel.name, res.value.detail);
    } else {
      alertFailure(m(msg("Connection test failed")), res);
    }
  }

  const inputBoxStyle = {
    background: theme.subtle,
    cornerRadius: 10,
  } as const;

  return (
    <View layout={{ gap: 20 }}>
      {pendingPairings.length > 0 ? (
        <GroupedSection title={m(msg("Pending pairing approvals"))}>
          {pendingPairings.map((pairing) => (
            <View
              key={pairing.id}
              layout={{
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: 12,
                paddingBottom: 12,
                gap: 8,
              }}
            >
              <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
                {pairing.displayName ?? pairing.externalId}
              </Text>
              <Text fontSize={13} color={theme.secondary}>
                {`${pairing.code} · ${pairing.targetKind} · ${pairing.externalId}`}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  label={m(msg("Approve"))}
                  onPress={() =>
                    void runAtomCommand(
                      appAtomRegistry,
                      botClients.resolvePairing,
                      { environmentId, input: { id: pairing.id, decision: "approve" } },
                      { reportFailure: false },
                    )
                  }
                />
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Reject"))}
                  onPress={() =>
                    void runAtomCommand(
                      appAtomRegistry,
                      botClients.resolvePairing,
                      { environmentId, input: { id: pairing.id, decision: "reject" } },
                      { reportFailure: false },
                    )
                  }
                />
              </View>
            </View>
          ))}
        </GroupedSection>
      ) : null}

      {pendingEscalations.length > 0 ? (
        <GroupedSection title={m(msg("Pending task authorizations"))}>
          {pendingEscalations.map((esc) => (
            <View
              key={esc.id}
              layout={{
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: 12,
                paddingBottom: 12,
                gap: 8,
              }}
            >
              <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                {esc.summary}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  label={m(msg("Approve"))}
                  onPress={() =>
                    void runAtomCommand(
                      appAtomRegistry,
                      botClients.resolveEscalation,
                      { environmentId, input: { id: esc.id, decision: "approve" } },
                      { reportFailure: false },
                    )
                  }
                />
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Reject"))}
                  onPress={() =>
                    void runAtomCommand(
                      appAtomRegistry,
                      botClients.resolveEscalation,
                      { environmentId, input: { id: esc.id, decision: "reject" } },
                      { reportFailure: false },
                    )
                  }
                />
              </View>
            </View>
          ))}
        </GroupedSection>
      ) : null}

      <GroupedSection title={props.target.label}>
        {profiles.map((profile) => (
          <View
            key={profile.id}
            layout={{
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 12,
              paddingBottom: 12,
              gap: 10,
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View
                layout={{ width: 28, height: 28 }}
                style={{
                  background:
                    profile.avatar.kind === "bloub" ? profile.avatar.color : theme.primary,
                  cornerRadius: 14,
                }}
              />
              <View layout={{ flex: 1, gap: 2 }}>
                <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
                  {profile.name}
                </Text>
                <Text fontSize={13} color={theme.secondary}>
                  {`${profile.defaultModelSelection.instanceId}/${profile.defaultModelSelection.model} · ${profile.maxRuntimeMode}`}
                </Text>
              </View>
            </View>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone="primary"
                label={m(msg("Open chat"))}
                onPress={() => void handleOpenBot(profile.id)}
              />
              <Button
                compact
                tone="secondary"
                label={m(msg("Edit"))}
                onPress={() => loadBotIntoForm(profile)}
              />
              <Button
                compact
                tone="danger"
                label={m(msg("Delete"))}
                onPress={() =>
                  void runAtomCommand(
                    appAtomRegistry,
                    botClients.deleteProfile,
                    { environmentId, input: { id: profile.id } },
                    { reportFailure: false },
                  )
                }
              />
            </View>
          </View>
        ))}

        <View
          key={`bot-form:${formNonce}`}
          layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 14, paddingBottom: 14, gap: 10 }}
        >
          <View
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={inputBoxStyle}
          >
            <TextInput
              defaultValue={botName}
              onTextChanged={(change) => setBotName(change.text)}
              placeholder={m(msg("Bot name (e.g. Oncall Assistant)"))}
              layout={{ minHeight: 32 }}
            />
          </View>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {BOT_WINKFOLD_VARIANTS.map((variant) => (
              <Pressable
                key={variant}
                onPress={() => setAvatar({ ...avatar, variant, avatarId: null })}
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 5, paddingBottom: 5 }}
                style={{
                  background: avatar.variant === variant ? theme.primary : theme.subtle,
                  cornerRadius: 12,
                }}
              >
                <Text
                  fontSize={12}
                  color={avatar.variant === variant ? theme.primaryForeground : theme.foreground}
                >
                  {variant}
                </Text>
              </Pressable>
            ))}
          </View>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {BOT_WINKFOLD_SHAPES.map((shape) => (
              <Pressable
                key={shape}
                onPress={() => setAvatar({ ...avatar, shape })}
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 5, paddingBottom: 5 }}
                style={{
                  background: avatar.shape === shape ? theme.primary : theme.subtle,
                  cornerRadius: 12,
                }}
              >
                <Text
                  fontSize={12}
                  color={avatar.shape === shape ? theme.primaryForeground : theme.foreground}
                >
                  {shape}
                </Text>
              </Pressable>
            ))}
          </View>
          <Pressable
            layout={{ padding: 12, gap: 4 }}
            style={inputBoxStyle}
            onPress={() =>
              openModelPickerForDraft({
                environmentId,
                projectId,
                selection: model ?? null,
                runtimeMode: maxRuntimeMode,
                onSelectModel: setSelection,
                onUpdateRuntimeMode: setMaxRuntimeMode,
                bot: true,
              })
            }
          >
            <Text fontSize={16} color={theme.foreground}>
              {m(msg("Model and reasoning settings"))}
            </Text>
            <Text fontSize={14} color={theme.secondary}>
              {[
                current?.providerLabel ?? model?.instanceId,
                current?.label ?? model?.model,
                ...controls.map((control) => control.value),
                maxRuntimeMode,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </Pressable>
          <View
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={inputBoxStyle}
          >
            <TextInput
              defaultValue={systemPromptPrefix}
              multiline
              onTextChanged={(change) => setSystemPromptPrefix(change.text)}
              placeholder={m(msg("Optional role instructions or playbook prefix..."))}
              layout={{ minHeight: 64 }}
            />
          </View>
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Pressable
              onPress={() => setSkillPolicy("inherit")}
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
              style={{
                background: skillPolicy === "inherit" ? theme.primary : theme.subtle,
                cornerRadius: 14,
              }}
            >
              <Text
                fontSize={13}
                color={skillPolicy === "inherit" ? theme.primaryForeground : theme.foreground}
              >
                {m(msg("Inherit all skills"))}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setSkillPolicy("allowlist")}
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
              style={{
                background: skillPolicy === "allowlist" ? theme.primary : theme.subtle,
                cornerRadius: 14,
              }}
            >
              <Text
                fontSize={13}
                color={skillPolicy === "allowlist" ? theme.primaryForeground : theme.foreground}
              >
                {m(msg("Allowlist only"))}
              </Text>
            </Pressable>
          </View>
          {skillPolicy === "allowlist" ? (
            <View
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
              style={inputBoxStyle}
            >
              <TextInput
                defaultValue={allowedSkillsText}
                onTextChanged={(change) => setAllowedSkillsText(change.text)}
                placeholder={m(msg("Allowed skill names, comma-separated"))}
                layout={{ minHeight: 32 }}
              />
            </View>
          ) : null}
          <View layout={{ flexDirection: "row", gap: 8 }}>
            {editingBotId ? (
              <Button compact tone="secondary" label={m(msg("Cancel"))} onPress={resetBotForm} />
            ) : null}
            <Button
              compact
              tone="primary"
              disabled={!botName.trim() || !model}
              label={editingBotId ? m(msg("Update bot")) : m(msg("Create bot"))}
              onPress={() => void handleSaveBot()}
            />
          </View>
        </View>
      </GroupedSection>

      <GroupedSection title={m(msg("Feishu channels"))}>
        {channels.map((ch) => {
          const st = statuses.get(ch.id);
          return (
            <View
              key={ch.id}
              layout={{
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: 12,
                paddingBottom: 12,
                gap: 10,
              }}
            >
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
                    {ch.name}
                  </Text>
                  <Text fontSize={13} color={theme.secondary}>
                    {`${st?.state ?? (ch.enabled ? "connecting" : "disabled")}${
                      ch.config.kind === "feishu" ? ` · ${ch.config.appId}` : ""
                    }`}
                  </Text>
                </View>
                <Switch
                  value={ch.enabled}
                  onChange={(enabled) =>
                    void runAtomCommand(
                      appAtomRegistry,
                      botClients.setChannelEnabled,
                      { environmentId, input: { id: ch.id, enabled } },
                      { reportFailure: false },
                    )
                  }
                />
              </View>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Test"))}
                  onPress={() => void handleTestChannel(ch)}
                />
                <Button
                  compact
                  tone="danger"
                  label={m(msg("Delete"))}
                  onPress={() =>
                    void runAtomCommand(
                      appAtomRegistry,
                      botClients.deleteChannel,
                      { environmentId, input: { id: ch.id } },
                      { reportFailure: false },
                    )
                  }
                />
              </View>
            </View>
          );
        })}

        {profiles.length > 0 ? (
          <View
            key={`feishu-form:${feishuFormNonce}`}
            layout={{
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 14,
              paddingBottom: 14,
              gap: 10,
            }}
          >
            <Text fontSize={13} color={theme.secondary}>
              {m(msg("Connect Feishu Bot (Long Connection)"))}
            </Text>
            {profiles.length > 1 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {profiles.map((p) => {
                  const selected = (feishuBotId ?? profiles[0]?.id) === p.id;
                  return (
                    <Pressable
                      key={p.id}
                      onPress={() => setFeishuBotId(p.id)}
                      layout={{
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 5,
                        paddingBottom: 5,
                      }}
                      style={{
                        background: selected ? theme.primary : theme.subtle,
                        cornerRadius: 12,
                      }}
                    >
                      <Text
                        fontSize={12}
                        color={selected ? theme.primaryForeground : theme.foreground}
                      >
                        {p.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            <View
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
              style={inputBoxStyle}
            >
              <TextInput
                defaultValue={feishuName}
                onTextChanged={(change) => setFeishuName(change.text)}
                placeholder={m(msg("Channel label"))}
                layout={{ minHeight: 32 }}
              />
            </View>
            <View
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
              style={inputBoxStyle}
            >
              <TextInput
                defaultValue={feishuAppId}
                onTextChanged={(change) => setFeishuAppId(change.text)}
                placeholder={m(msg("Feishu App ID (cli_...)"))}
                layout={{ minHeight: 32 }}
              />
            </View>
            <View
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
              style={inputBoxStyle}
            >
              <TextInput
                defaultValue={feishuAppSecret}
                onTextChanged={(change) => setFeishuAppSecret(change.text)}
                placeholder={m(msg("Feishu App Secret"))}
                layout={{ minHeight: 32 }}
              />
            </View>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <Pressable
                onPress={() => setFeishuDomain("feishu")}
                layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                style={{
                  background: feishuDomain === "feishu" ? theme.primary : theme.subtle,
                  cornerRadius: 14,
                }}
              >
                <Text
                  fontSize={13}
                  color={feishuDomain === "feishu" ? theme.primaryForeground : theme.foreground}
                >
                  {m(msg("Feishu (CN)"))}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setFeishuDomain("lark")}
                layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                style={{
                  background: feishuDomain === "lark" ? theme.primary : theme.subtle,
                  cornerRadius: 14,
                }}
              >
                <Text
                  fontSize={13}
                  color={feishuDomain === "lark" ? theme.primaryForeground : theme.foreground}
                >
                  {m(msg("Lark (Global)"))}
                </Text>
              </Pressable>
            </View>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text fontSize={15} color={theme.foreground}>
                {m(msg("Require @mention in groups"))}
              </Text>
              <Switch value={feishuGroupRequireMention} onChange={setFeishuGroupRequireMention} />
            </View>
            <Button
              compact
              tone="primary"
              disabled={!feishuAppId.trim() || !feishuAppSecret.trim()}
              label={m(msg("Connect Feishu Bot"))}
              onPress={() => void handleConnectFeishu()}
            />
          </View>
        ) : null}
      </GroupedSection>

      {rooms.length > 0 ? (
        <GroupedSection title={m(msg("Group rooms"))}>
          <View layout={{ gap: 8, paddingTop: 4, paddingBottom: 4 }}>
            {rooms.map((room) => (
              <View
                key={room.id}
                layout={{
                  gap: 2,
                  paddingLeft: 12,
                  paddingRight: 12,
                  paddingTop: 6,
                  paddingBottom: 6,
                }}
              >
                <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                  {room.name}
                </Text>
                <Text fontSize={12} color={theme.secondary}>
                  {room.memberBotIds
                    .map((id) => {
                      const found = profiles.find((p) => p.id === id);
                      return found ? `@${found.name}` : id;
                    })
                    .join(" · ")}
                </Text>
              </View>
            ))}
          </View>
        </GroupedSection>
      ) : null}
    </View>
  );
}
