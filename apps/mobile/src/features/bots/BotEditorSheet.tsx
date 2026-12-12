import {
  getLivingAvatarPalette,
  getStaticShapePath,
  type LivingAvatarShape,
} from "@t3tools/bot-avatar";
import {
  BOT_LIVING_PALETTES,
  livingShapeOptions,
  shuffleLivingAvatar,
  BOT_WINKFOLD_PALETTES,
  BOT_WINKFOLD_SHAPES,
  BOT_WINKFOLD_VARIANTS,
  resolveLivingAvatarInput,
  withLivingShape,
  toEditableLivingAvatar,
  toEditableWinkfoldAvatar,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import { changeModelOption, switchBotModel } from "@t3tools/client-runtime/model-traits";
import {
  type BotLivingAvatar,
  type BotProfile,
  type BotWinkfoldAvatar,
  type BotWinkfoldShape,
  type BotWinkfoldVariant,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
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
import { groupByProvider } from "../../lib/modelOptions";
import { botClients } from "../../state/bots";
import { useEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { RUNTIME_MODE_CHOICES } from "../threads/thread-settings-options";
import { BotAvatar } from "./BotAvatar";
import { botRuntimeModeLabel, useBotModel } from "./useBotModel";

const LOCAL_MACHINE_SENTINEL = "__local__";

function Separated({ children }: { readonly children: React.ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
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

function livingShapeLabel(
  gt: ReturnType<typeof useGT>,
  shape: LivingAvatarShape,
  primary = false,
): string {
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
      return gt`Five-point star`;
    case "tiltedSquare":
      return primary ? gt`Square` : gt`Tilted square`;
    case "spark":
      return primary ? gt`Star` : gt`Spark`;
    case "clover":
      return gt`Clover`;
    case "flower":
      return gt`Flower`;
    case "triangle":
      return gt`Triangle`;
    case "pentagon":
      return gt`Pentagon`;
    case "burst":
      return gt`Burst`;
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
  readonly disabled?: boolean;
  readonly profile: BotProfile | null;
  readonly onOpenChat?: (environmentId: EnvironmentId, profile: BotProfile) => void;
  readonly onClose: () => void;
}

export function BotEditorSheet({
  environmentId,
  environmentLabel,
  availableEnvironments,
  disabled,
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
  const linkedEnvironments = useLinkedEnvironments(hostEnvironmentId);

  const upsertProfile = useAtomCommand(botClients.upsertProfile, { reportFailure: false });
  const deleteProfile = useAtomCommand(botClients.deleteProfile, { reportFailure: false });

  const [open, setOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(profile?.name ?? "");
  const [initialAvatar] = useState<BotLivingAvatar | BotWinkfoldAvatar>(() =>
    profile?.avatar.kind === "winkfold"
      ? profile.avatar
      : toEditableLivingAvatar(profile?.avatar, profile?.name ?? "t3-bot"),
  );
  const [avatar, setAvatar] = useState(initialAvatar);
  const [previewState, setPreviewState] = useState<BotAvatarVisualState>("idle");
  const [avatarExpanded, setAvatarExpanded] = useState(false);
  const [customModelSelection, setCustomModelSelection] = useState<{
    readonly environmentId: EnvironmentId;
    readonly selection: ModelSelection;
  } | null>(null);
  const {
    model: modelSelection,
    current,
    available,
    label,
    controls,
  } = useBotModel(
    hostEnvironmentId,
    profile?.workspaceProjectId ?? null,
    customModelSelection?.environmentId === hostEnvironmentId
      ? customModelSelection.selection
      : (profile?.defaultModelSelection ?? null),
  );
  const selectModel = (selection: ModelSelection) =>
    setCustomModelSelection({ environmentId: hostEnvironmentId, selection });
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

  const groups = groupByProvider(available);
  const modelMenuActions: ComponentProps<typeof Menu>["actions"] = groups.flatMap(
    (group): ComponentProps<typeof Menu>["actions"] => {
      const subactions = group.models.map((model) => ({
        id: model.key,
        title: model.subtitle ? `${model.label} · ${model.subtitle}` : model.label,
        state: model === current ? ("on" as const) : ("off" as const),
      }));
      return groups.length === 1
        ? subactions
        : [{ id: group.providerKey, title: group.providerLabel, subactions }];
    },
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
    if (disabled || !trimmedName || saving || !modelSelection) return;
    setSaving(true);
    setErrorText(null);
    const res = await upsertProfile({
      environmentId: hostEnvironmentId,
      input: {
        ...(profile ? { id: profile.id } : {}),
        name: trimmedName,
        ...(!profile || avatar !== initialAvatar ? { avatar } : {}),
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
      setOpen(false);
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
      setAvatar(
        shuffleLivingAvatar(
          avatar,
          `${name.trim() || "bot"}-${Math.random().toString(36).slice(2, 8)}`,
        ),
      );
      return;
    }
    setAvatar({
      ...avatar,
      avatarId: null,
      seed: `${name.trim() || "bot"}-${Math.random().toString(36).slice(2, 8)}`,
    });
  }

  const saveLabel = profile ? gt`Save changes` : gt`Create bot`;
  const saveDisabled = disabled || !name.trim() || saving || !modelSelection;

  return (
    <Sheet
      isOpen={open}
      dismissDisabled={saving}
      onClose={onClose}
      title={profile ? gt`Edit bot` : gt`New bot`}
      headerActions={[
        {
          accessibilityLabel: saveLabel,
          icon: "checkmark",
          disabled: saveDisabled,
          onPress: () => void handleSave(),
        },
      ]}
    >
      <SheetScrollView
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-4"
      >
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
              className="size-11 items-center justify-center rounded-full bg-subtle active:opacity-70"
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
                  ? livingShapeLabel(gt, resolveLivingAvatarInput(avatar).shape)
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
                      {livingShapeOptions(avatar).map(({ choices, selected: current }, index) => (
                        <View
                          key={index === 0 ? "shapes" : "variants"}
                          className={
                            index === 0
                              ? "flex-row flex-wrap gap-1.5"
                              : "flex-row flex-wrap gap-1.5 border-t border-border-subtle pt-2"
                          }
                        >
                          {choices.map((shape) => {
                            const selected = current === shape;
                            const label = livingShapeLabel(gt, shape, index === 0);
                            const tintColor = getLivingAvatarPalette(avatar.palette).base;
                            return (
                              <Pressable
                                className={`min-h-[44px] flex-row items-center gap-1.5 rounded-full px-2.5 py-1.5 android:min-h-[48px] ${
                                  selected ? "bg-primary" : "bg-subtle"
                                }`}
                                key={shape}
                                accessibilityRole="button"
                                accessibilityState={{ selected }}
                                accessibilityLabel={label}
                                onPress={() => setAvatar(withLivingShape(avatar, shape))}
                              >
                                <Svg height={14} viewBox="0 0 100 100" width={14}>
                                  <Path
                                    d={getStaticShapePath(shape, 48)}
                                    fill={selected ? "#ffffff" : tintColor}
                                  />
                                </Svg>
                                <Text
                                  textRole="caption"
                                  className={
                                    selected ? "text-primary-foreground" : "text-foreground"
                                  }
                                >
                                  {label}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      ))}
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
                  const next = available.find((entry) => entry.key === nativeEvent.event);
                  if (next && modelSelection)
                    selectModel(switchBotModel(modelSelection, next.selection, next.capabilities));
                }}
              >
                <ListRow label={gt`Model`} description={label} onPress={() => {}} />
              </Menu>
            ) : (
              <ListRow label={gt`Model`} description={label} disabled onPress={() => {}} />
            )}
          </View>
          {controls.map((control) => (
            <Separated key={control.id}>
              <Menu
                actions={control.choices.map((choice, index) => ({
                  id: String(index),
                  title: choice.label,
                  state: choice.id === control.selected ? "on" : "off",
                }))}
                onPressAction={({ nativeEvent }) => {
                  const choice = control.choices[Number(nativeEvent.event)];
                  if (choice && modelSelection)
                    selectModel(changeModelOption(modelSelection, control.id, choice.id));
                }}
              >
                <ListRow label={control.title} detail={control.value} onPress={() => {}} />
              </Menu>
            </Separated>
          ))}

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
            <Menu
              actions={RUNTIME_MODE_CHOICES.map(({ mode }) => ({
                id: mode,
                title: botRuntimeModeLabel(gt, mode),
                state: mode === maxRuntimeMode ? "on" : "off",
              }))}
              onPressAction={({ nativeEvent }) => {
                const choice = RUNTIME_MODE_CHOICES.find(({ mode }) => mode === nativeEvent.event);
                if (choice) setMaxRuntimeMode(choice.mode);
              }}
            >
              <ListRow
                label={gt`Permission ceiling`}
                detail={botRuntimeModeLabel(gt, maxRuntimeMode)}
                onPress={() => {}}
              />
            </Menu>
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
        ) : (
          <Button
            disabled={saveDisabled}
            label={saveLabel}
            loading={saving}
            onPress={() => void handleSave()}
            tone="primary"
          />
        )}
      </SheetScrollView>
    </Sheet>
  );
}
