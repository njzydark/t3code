import { useAtomValue } from "@effect/atom-react";
import { getLivingAvatarPalette, getStaticShapePath } from "@t3tools/bot-avatar";
import {
  BOT_LIVING_PALETTES,
  BOT_LIVING_SHAPES,
  BOT_WINKFOLD_PALETTES,
  BOT_WINKFOLD_SHAPES,
  BOT_WINKFOLD_VARIANTS,
  toEditableLivingAvatar,
  toEditableWinkfoldAvatar,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import {
  type BotLivingAvatar,
  type BotLivingShape,
  type BotProfile,
  type BotWinkfoldAvatar,
  type BotWinkfoldShape,
  type BotWinkfoldVariant,
  type EnvironmentId,
  type ModelSelection,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { PALETTES } from "@winkfold/avatars/core";
import { useGT } from "gt-react-native";
import { type ComponentProps, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { botClients } from "../../state/bots";
import { useEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotAvatar } from "./BotAvatar";

const LOCAL_MACHINE_SENTINEL = "__local__";
const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
}

function pickInitialModel(
  providers: ReadonlyArray<ServerProvider>,
  existing?: ModelSelection | null,
): ModelSelection {
  if (existing) return existing;
  const preferred =
    providers.find(
      (entry) => entry.enabled && entry.instanceId !== "devReplay" && entry.models[0],
    ) ??
    providers.find((entry) => entry.enabled && entry.models[0]) ??
    providers.find((entry) => entry.models[0]);
  if (preferred?.models[0]) {
    return createModelSelection(preferred.instanceId, preferred.models[0].slug);
  }
  return createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4");
}

function formatModelLabel(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  const model = provider?.models.find((entry) => entry.slug === selection.model);
  const providerName = provider?.displayName ?? selection.instanceId;
  const modelName = model?.name ?? selection.model;
  return `${providerName} · ${modelName}`;
}

const PREVIEW_STATES: ReadonlyArray<BotAvatarVisualState> = [
  "idle",
  "thinking",
  "working",
  "alert",
  "notify",
  "done",
  "error",
  "sleep",
];

function livingShapeLabel(gt: ReturnType<typeof useGT>, shape: BotLivingShape): string {
  switch (shape) {
    case "pebble":
      return gt`Pebble`;
    case "squircle":
      return gt`Squircle`;
    case "circle":
      return gt`Circle`;
    case "cloud":
      return gt`Cloud`;
    case "droplet":
      return gt`Droplet`;
    case "capsule":
      return gt`Capsule`;
    case "hexagon":
      return gt`Hexagon`;
    case "star":
      return gt`Star`;
  }
}

function avatarStateLabel(gt: ReturnType<typeof useGT>, state: BotAvatarVisualState): string {
  switch (state) {
    case "idle":
      return gt`Idle`;
    case "thinking":
      return gt`Thinking`;
    case "working":
      return gt`Working`;
    case "alert":
      return gt`Alert`;
    case "notify":
      return gt`Notify`;
    case "done":
      return gt`Done`;
    case "error":
      return gt`Error`;
    case "sleep":
      return gt`Sleep`;
  }
}

function variantLabel(gt: ReturnType<typeof useGT>, variant: BotWinkfoldVariant): string {
  switch (variant) {
    case "blocks":
      return gt`Blocks`;
    case "doodles":
      return gt`Doodles`;
    case "bloom":
      return gt`Bloom`;
    case "profiles":
      return gt`Profiles`;
  }
}

function shapeLabel(gt: ReturnType<typeof useGT>, shape: BotWinkfoldShape): string {
  switch (shape) {
    case "auto":
      return gt`Auto`;
    case "circle":
      return gt`Circle`;
    case "squircle":
      return gt`Squircle`;
    case "square":
      return gt`Square`;
  }
}

export interface BotEditorSheetProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string | undefined;
  readonly availableEnvironments?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly profile: BotProfile | null;
  readonly onOpenChat?: (environmentId: EnvironmentId, profile: BotProfile) => void;
  readonly onClose: () => void;
}

export function BotEditorSheet({
  environmentId,
  environmentLabel,
  availableEnvironments,
  profile,
  onOpenChat,
  onClose,
}: BotEditorSheetProps) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const hostCandidates = (() => {
    const byId = new Map<EnvironmentId, string>();
    const source =
      availableEnvironments && availableEnvironments.length > 0
        ? availableEnvironments
        : environments.filter((env) => env.connection.phase === "connected");
    for (const env of source) {
      byId.set(env.environmentId, env.label);
    }
    if (!byId.has(environmentId)) {
      byId.set(environmentId, environmentLabel ?? String(environmentId));
    }
    return [...byId.entries()].map(([id, label]) => ({ environmentId: id, label }));
  })();

  const [hostEnvironmentId, setHostEnvironmentId] = useState<EnvironmentId>(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(hostEnvironmentId)) ?? EMPTY_PROVIDERS;
  const linkedEnvironments = useLinkedEnvironments(hostEnvironmentId);

  const upsertProfile = useAtomCommand(botClients.upsertProfile, { reportFailure: false });
  const deleteProfile = useAtomCommand(botClients.deleteProfile, { reportFailure: false });

  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(profile?.name ?? "");
  const [avatar, setAvatar] = useState<BotLivingAvatar | BotWinkfoldAvatar>(() =>
    profile?.avatar.kind === "winkfold"
      ? profile.avatar
      : toEditableLivingAvatar(profile?.avatar, profile?.name ?? "t3-bot"),
  );
  const [previewState, setPreviewState] = useState<BotAvatarVisualState>("idle");
  const [avatarExpanded, setAvatarExpanded] = useState(false);
  const [customModelSelection, setCustomModelSelection] = useState<{
    readonly environmentId: EnvironmentId;
    readonly selection: ModelSelection;
  } | null>(null);
  const modelSelection =
    customModelSelection !== null && customModelSelection.environmentId === hostEnvironmentId
      ? customModelSelection.selection
      : pickInitialModel(
          providers,
          profile && hostEnvironmentId === environmentId ? profile.defaultModelSelection : null,
        );
  const [maxRuntimeMode, setMaxRuntimeMode] = useState<RuntimeMode>(
    profile?.maxRuntimeMode ?? "full-access",
  );
  const [dispatchMachineId, setDispatchMachineId] = useState<string>(
    profile?.dispatchPolicy.defaultEnvironmentId ?? LOCAL_MACHINE_SENTINEL,
  );
  const [systemPromptPrefix, setSystemPromptPrefix] = useState(profile?.systemPromptPrefix ?? "");
  const [errorText, setErrorText] = useState<string | null>(null);

  const selectedHostLabel =
    hostCandidates.find((entry) => entry.environmentId === hostEnvironmentId)?.label ??
    environmentLabel;

  const enabledProviders = providers.filter((entry) => entry.enabled && entry.models.length > 0);
  const modelMenuActions: ComponentProps<typeof Menu>["actions"] =
    enabledProviders.length > 1
      ? enabledProviders.map((provider) => ({
          id: `provider:${provider.instanceId}`,
          title: provider.displayName ?? provider.instanceId,
          subactions: provider.models.map((model) => ({
            id: `model:${provider.instanceId}::${model.slug}`,
            title: model.name,
            state:
              modelSelection.instanceId === provider.instanceId &&
              modelSelection.model === model.slug
                ? ("on" as const)
                : ("off" as const),
          })),
        }))
      : enabledProviders.flatMap((provider) =>
          provider.models.map((model) => ({
            id: `model:${provider.instanceId}::${model.slug}`,
            title: model.name,
            state:
              modelSelection.instanceId === provider.instanceId &&
              modelSelection.model === model.slug
                ? ("on" as const)
                : ("off" as const),
          })),
        );

  const remoteMachines = (() => {
    const byId = new Map<EnvironmentId, string>();
    for (const [linkedId, label] of linkedEnvironments.entries()) {
      if (linkedId !== hostEnvironmentId) byId.set(linkedId, label);
    }
    for (const env of environments) {
      if (env.environmentId !== hostEnvironmentId && !byId.has(env.environmentId)) {
        byId.set(env.environmentId, env.label);
      }
    }
    return [...byId.entries()].map(([id, label]) => ({ id, label }));
  })();

  const localMachineLabel = selectedHostLabel
    ? `${gt`This machine`} (${selectedHostLabel})`
    : gt`This machine`;
  const selectedMachineLabel =
    dispatchMachineId === LOCAL_MACHINE_SENTINEL
      ? localMachineLabel
      : (remoteMachines.find((m) => m.id === dispatchMachineId)?.label ?? dispatchMachineId);

  const machineMenuActions: ComponentProps<typeof Menu>["actions"] = [
    {
      id: LOCAL_MACHINE_SENTINEL,
      title: localMachineLabel,
      state: dispatchMachineId === LOCAL_MACHINE_SENTINEL ? "on" : "off",
    },
    ...remoteMachines.map((machine) => ({
      id: machine.id,
      title: machine.label,
      state: dispatchMachineId === machine.id ? ("on" as const) : ("off" as const),
    })),
  ];

  async function handleSave() {
    const trimmedName = name.trim();
    if (!trimmedName || saving) return;
    setSaving(true);
    setErrorText(null);
    const res = await upsertProfile({
      environmentId: hostEnvironmentId,
      input: {
        ...(profile ? { id: profile.id } : {}),
        name: trimmedName,
        avatar,
        defaultModelSelection: modelSelection,
        maxRuntimeMode,
        dispatchPolicy: {
          workerModelSelection: profile?.dispatchPolicy.workerModelSelection ?? null,
          defaultEnvironmentId:
            dispatchMachineId === LOCAL_MACHINE_SENTINEL
              ? null
              : (dispatchMachineId as EnvironmentId),
          allowedEnvironmentIds: profile?.dispatchPolicy.allowedEnvironmentIds ?? [],
        },
        systemPromptPrefix: systemPromptPrefix.trim() || null,
      },
    });
    setSaving(false);
    if (res._tag === "Success") {
      onClose();
    } else {
      setErrorText(gt`Failed to save bot configuration.`);
    }
  }

  function handleConfirmDelete() {
    if (!profile) return;
    Alert.alert(
      gt`Delete "${{ name: profile.name }}"?`,
      gt`Its channels will be disconnected and its workspace will be removed.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete`,
          style: "destructive",
          onPress: () => {
            void deleteProfile({
              environmentId: hostEnvironmentId,
              input: { id: profile.id },
            }).then((res) => {
              if (res._tag === "Success") onClose();
            });
          },
        },
      ],
    );
  }

  function handleRandomizeAvatar() {
    if (avatar.kind === "living") {
      const shapeCandidates = BOT_LIVING_SHAPES.filter((entry) => entry !== avatar.shape);
      const paletteCandidates = BOT_LIVING_PALETTES.filter((entry) => entry !== avatar.palette);
      const nextShape =
        shapeCandidates[Math.floor(Math.random() * shapeCandidates.length)] ?? avatar.shape;
      const nextPalette =
        paletteCandidates[Math.floor(Math.random() * paletteCandidates.length)] ?? avatar.palette;
      setAvatar({
        kind: "living",
        shape: nextShape,
        palette: nextPalette,
        seed: `${name.trim() || "bot"}-${Math.random().toString(36).slice(2, 8)}`,
      });
      return;
    }
    setAvatar({
      ...avatar,
      avatarId: null,
      seed: `${name.trim() || "bot"}-${Math.random().toString(36).slice(2, 8)}`,
    });
  }

  return (
    <Sheet dismissDisabled={saving} onClose={onClose} title={profile ? gt`Edit bot` : gt`New bot`}>
      <SheetScrollView className="flex-1" contentContainerClassName="gap-5 px-4 pt-4">
        {errorText ? (
          <View className="rounded-2xl bg-danger/12 px-4 py-3">
            <Text textRole="footnote" className="text-danger-foreground">
              {errorText}
            </Text>
          </View>
        ) : null}

        <ListSection
          title={selectedHostLabel ? `${gt`Identity`} · ${selectedHostLabel}` : gt`Identity`}
        >
          <View className="flex-row items-center gap-3 px-4 py-3">
            <View className="shrink-0 items-center justify-center overflow-visible p-0.5">
              <BotAvatar avatar={avatar} interactive size={50} state={previewState} />
            </View>
            <AppTextInput
              className="min-w-0 flex-1"
              editable={!saving}
              onChangeText={setName}
              placeholder={gt`e.g. Oncall Assistant`}
              value={name}
            />
            <Pressable
              accessibilityLabel={gt`Randomize avatar`}
              className="size-10 items-center justify-center rounded-full bg-subtle active:opacity-70"
              disabled={saving}
              onPress={handleRandomizeAvatar}
            >
              <SymbolView
                name="arrow.clockwise"
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
            </Pressable>
          </View>

          <Separated>
            <ListRow
              label={gt`Customize avatar`}
              detail={
                avatar.kind === "living"
                  ? `${gt`Living`} · ${livingShapeLabel(gt, avatar.shape)}`
                  : `${variantLabel(gt, avatar.variant)} · ${shapeLabel(gt, avatar.shape)}`
              }
              onPress={() => setAvatarExpanded((prev) => !prev)}
            />
          </Separated>

          {avatarExpanded ? (
            <Separated>
              <View className="gap-3.5 px-4 py-3.5">
                <SegmentedControl<"living" | "winkfold">
                  onSelect={(nextKind) => {
                    if (nextKind === "living" && avatar.kind !== "living") {
                      setAvatar(toEditableLivingAvatar(avatar, name.trim() || "t3-bot"));
                    } else if (nextKind === "winkfold" && avatar.kind !== "winkfold") {
                      setAvatar(toEditableWinkfoldAvatar(avatar, name.trim() || "t3-bot"));
                    }
                  }}
                  options={[
                    { value: "living", label: gt`Living` },
                    { value: "winkfold", label: gt`Classic` },
                  ]}
                  selected={avatar.kind}
                  size="compact"
                  variant="card"
                />

                {avatar.kind === "living" ? (
                  <>
                    <View className="items-center gap-1.5 rounded-2xl bg-subtle/60 py-3">
                      <BotAvatar
                        avatar={avatar}
                        interactive
                        showAura
                        size={72}
                        state={previewState}
                      />
                      <Text textRole="caption" className="text-foreground-muted">
                        {gt`Tap avatar to poke`}
                      </Text>
                    </View>

                    <View className="gap-1.5">
                      <Text textRole="caption" className="text-foreground-muted">
                        {gt`Preview state`}
                      </Text>
                      <View className="flex-row flex-wrap gap-1.5">
                        {PREVIEW_STATES.map((stateOption) => {
                          const selected = previewState === stateOption;
                          return (
                            <Pressable
                              className={`rounded-full px-2.5 py-1 ${
                                selected ? "bg-primary" : "bg-subtle"
                              }`}
                              key={stateOption}
                              onPress={() => setPreviewState(stateOption)}
                            >
                              <Text
                                textRole="caption"
                                className={selected ? "text-primary-foreground" : "text-foreground"}
                              >
                                {avatarStateLabel(gt, stateOption)}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>

                    <View className="gap-1.5">
                      <Text textRole="caption" className="text-foreground-muted">
                        {gt`Shape`}
                      </Text>
                      <View className="flex-row flex-wrap gap-1.5">
                        {BOT_LIVING_SHAPES.map((shape) => {
                          const selected = avatar.shape === shape;
                          const tintColor = getLivingAvatarPalette(avatar.palette).base;
                          return (
                            <Pressable
                              className={`flex-row items-center gap-1.5 rounded-full px-2.5 py-1.5 ${
                                selected ? "bg-primary" : "bg-subtle"
                              }`}
                              key={shape}
                              onPress={() => setAvatar({ ...avatar, shape })}
                            >
                              <Svg height={14} viewBox="0 0 100 100" width={14}>
                                <Path
                                  d={getStaticShapePath(shape, 24)}
                                  fill={selected ? "#ffffff" : tintColor}
                                />
                              </Svg>
                              <Text
                                textRole="caption"
                                className={selected ? "text-primary-foreground" : "text-foreground"}
                              >
                                {livingShapeLabel(gt, shape)}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>

                    <View className="gap-1.5">
                      <Text textRole="caption" className="text-foreground-muted">
                        {gt`Palette`}
                      </Text>
                      <View className="flex-row flex-wrap items-center gap-2">
                        {BOT_LIVING_PALETTES.map((paletteId) => {
                          const entry = getLivingAvatarPalette(paletteId);
                          const selected = avatar.palette === paletteId;
                          return (
                            <Pressable
                              accessibilityLabel={paletteId}
                              className={`size-7 items-center justify-center rounded-full border-2 ${
                                selected ? "border-foreground" : "border-transparent"
                              }`}
                              key={paletteId}
                              onPress={() => setAvatar({ ...avatar, palette: paletteId })}
                              style={{ backgroundColor: entry.base }}
                            >
                              <View
                                style={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: 4,
                                  backgroundColor: entry.light,
                                  opacity: 0.75,
                                  transform: [{ translateX: -3 }, { translateY: -3 }],
                                }}
                              />
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  </>
                ) : (
                  <>
                    <SegmentedControl
                      onSelect={(variant) => setAvatar({ ...avatar, variant, avatarId: null })}
                      options={BOT_WINKFOLD_VARIANTS.map((variant) => ({
                        value: variant,
                        label: variantLabel(gt, variant),
                      }))}
                      selected={avatar.variant}
                      size="compact"
                      variant="card"
                    />

                    <SegmentedControl
                      onSelect={(shape) => setAvatar({ ...avatar, shape })}
                      options={BOT_WINKFOLD_SHAPES.map((shape) => ({
                        value: shape,
                        label: shapeLabel(gt, shape),
                      }))}
                      selected={avatar.shape}
                      size="compact"
                      variant="card"
                    />

                    <View className="flex-row flex-wrap items-center gap-2">
                      <Pressable
                        className={`rounded-full px-3 py-1 ${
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
                  </>
                )}
              </View>
            </Separated>
          ) : null}
        </ListSection>

        <ListSection title={gt`Model & permissions`}>
          {hostCandidates.length > 1 ? (
            profile === null ? (
              <Menu
                actions={hostCandidates.map((candidate) => ({
                  id: candidate.environmentId,
                  title: candidate.label,
                  state: candidate.environmentId === hostEnvironmentId ? "on" : "off",
                }))}
                onPressAction={({ nativeEvent }) => {
                  const nextId = nativeEvent.event as EnvironmentId;
                  setHostEnvironmentId(nextId);
                  if (dispatchMachineId === nextId) {
                    setDispatchMachineId(LOCAL_MACHINE_SENTINEL);
                  }
                }}
              >
                <ListRow
                  label={gt`Host machine`}
                  detail={selectedHostLabel ?? String(hostEnvironmentId)}
                  onPress={() => {}}
                />
              </Menu>
            ) : (
              <ListRow
                label={gt`Host machine`}
                detail={selectedHostLabel ?? String(hostEnvironmentId)}
                disabled
                onPress={() => {}}
              />
            )
          ) : null}

          <View className={hostCandidates.length > 1 ? "border-t border-border-subtle" : undefined}>
            {modelMenuActions.length > 0 ? (
              <Menu
                actions={modelMenuActions}
                onPressAction={({ nativeEvent }) => {
                  const raw = nativeEvent.event;
                  if (!raw.startsWith("model:")) return;
                  const payload = raw.slice("model:".length);
                  const sep = payload.indexOf("::");
                  if (sep <= 0) return;
                  const instanceId = ProviderInstanceId.make(payload.slice(0, sep));
                  const model = payload.slice(sep + 2);
                  setCustomModelSelection({
                    environmentId: hostEnvironmentId,
                    selection: createModelSelection(instanceId, model),
                  });
                }}
              >
                <ListRow
                  label={gt`Model`}
                  detail={formatModelLabel(modelSelection, providers)}
                  onPress={() => {}}
                />
              </Menu>
            ) : (
              <ListRow
                label={gt`Model`}
                detail={formatModelLabel(modelSelection, providers)}
                disabled
                onPress={() => {}}
              />
            )}
          </View>

          {remoteMachines.length > 0 ? (
            <Separated>
              <Menu
                actions={machineMenuActions}
                onPressAction={({ nativeEvent }) => {
                  setDispatchMachineId(nativeEvent.event);
                }}
              >
                <ListRow
                  label={gt`Target machine`}
                  detail={selectedMachineLabel}
                  onPress={() => {}}
                />
              </Menu>
            </Separated>
          ) : null}

          <Separated>
            <View className="gap-2 px-4 py-3">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Permission ceiling`}
              </Text>
              <SegmentedControl<RuntimeMode>
                onSelect={setMaxRuntimeMode}
                options={[
                  { value: "approval-required", label: gt`Approval` },
                  { value: "auto-accept-edits", label: gt`Auto` },
                  { value: "full-access", label: gt`Full` },
                ]}
                selected={maxRuntimeMode}
                size="compact"
                variant="card"
              />
            </View>
          </Separated>
        </ListSection>

        <ListSection
          title={gt`Extra instructions`}
          footer={gt`Optional · Also reads SOUL.md & MEMORY.md`}
        >
          <View className="p-3">
            <AppTextInput
              editable={!saving}
              multiline
              numberOfLines={3}
              onChangeText={setSystemPromptPrefix}
              placeholder={gt`Optional role instructions or playbook prefix...`}
              style={{ minHeight: 88, textAlignVertical: "top" }}
              value={systemPromptPrefix}
            />
          </View>
        </ListSection>

        <Button
          disabled={!name.trim() || saving}
          label={profile ? gt`Save changes` : gt`Create bot`}
          loading={saving}
          onPress={() => void handleSave()}
          tone="primary"
        />

        {profile ? (
          <ListSection>
            {onOpenChat ? (
              <ListActionRow
                icon="text.bubble"
                label={gt`Open chat`}
                onPress={() => {
                  onClose();
                  onOpenChat(hostEnvironmentId, profile);
                }}
              />
            ) : null}
            {onOpenChat ? (
              <Separated>
                <ListActionRow
                  icon="trash"
                  label={gt`Delete bot`}
                  onPress={handleConfirmDelete}
                  tone="danger"
                />
              </Separated>
            ) : (
              <ListActionRow
                icon="trash"
                label={gt`Delete bot`}
                onPress={handleConfirmDelete}
                tone="danger"
              />
            )}
          </ListSection>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
