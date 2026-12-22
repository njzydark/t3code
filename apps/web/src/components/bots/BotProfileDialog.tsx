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
  withLivingShape,
  toEditableLivingAvatar,
  toEditableWinkfoldAvatar,
  type BotAvatarVisualState,
} from "@t3tools/client-runtime/bot-avatar";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BotLivingAvatar,
  type BotProfile,
  type BotWinkfoldAvatar,
  type BotWinkfoldShape,
  type BotWinkfoldVariant,
  type EnvironmentId,
  type ModelSelection,
  ProviderInstanceId,
  resolveEnvironmentMachineKind,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import {
  BLOCKS_AVATARS,
  BLOOM_AVATARS,
  DOODLES_AVATARS,
  PALETTES,
  PROFILES_AVATARS,
  resolveAvatar,
  type CompiledAvatar,
} from "@winkfold/avatars/core";
import { T, useGT, Var } from "gt-react";
import { ShuffleIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { botClients } from "../../state/bots";
import { type EnvironmentPresentation, useEnvironmentProviders } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BotAvatar } from "./BotAvatar";

const WINKFOLD_PACK_POOL: Record<BotWinkfoldVariant, ReadonlyArray<CompiledAvatar>> = {
  blocks: BLOCKS_AVATARS,
  doodles: DOODLES_AVATARS,
  bloom: BLOOM_AVATARS,
  profiles: PROFILES_AVATARS,
};

const LOCAL_MACHINE_SENTINEL = "__local__";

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

function winkfoldVariantLabel(gt: ReturnType<typeof useGT>, variant: BotWinkfoldVariant): string {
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

function winkfoldShapeLabel(gt: ReturnType<typeof useGT>, shape: BotWinkfoldShape): string {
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

export function BotFormField({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string | undefined;
  htmlFor?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint ? (
          <span className="font-normal text-2xs text-muted-foreground/80">{hint}</span>
        ) : null}
      </Label>
      {children}
    </div>
  );
}

export function runtimeModeLabel(gt: ReturnType<typeof useGT>, mode: RuntimeMode): string {
  switch (mode) {
    case "approval-required":
      return gt`Approval required`;
    case "auto-accept-edits":
      return gt`Auto-accept edits`;
    case "full-access":
      return gt`Full access`;
    default:
      return mode;
  }
}

function pickInitialModelSelection(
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
  if (preferred && preferred.models[0]) {
    return createModelSelection(preferred.instanceId, preferred.models[0].slug);
  }
  return createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4");
}

function BotModelAndTraitsRow({
  environmentId,
  providers,
  selection,
  disabled,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly selection: ModelSelection;
  readonly disabled: boolean;
  readonly onChange: (next: ModelSelection) => void;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const activeEntry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection.instanceId,
    selection.model,
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ProviderModelPicker
        activeInstanceId={selection.instanceId}
        disabled={disabled}
        environmentId={environmentId}
        instanceEntries={instanceEntries}
        isComposerOwned={false}
        lockedProvider={null}
        model={selection.model}
        modelOptionsByInstance={modelOptionsByInstance}
        onInstanceModelChange={(instanceId, model) => {
          if (instanceId === selection.instanceId && model === selection.model) return;
          onChange(createModelSelection(instanceId, model));
        }}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
      />
      {activeEntry ? (
        <TraitsPicker
          allowPromptInjectedEffort={false}
          disabled={disabled}
          includePlanAgent={selectsPlanAgent(selection.options)}
          model={selection.model}
          modelOptions={selection.options ?? []}
          models={activeEntry.models}
          onModelOptionsChange={(options) =>
            onChange(createModelSelection(selection.instanceId, selection.model, options))
          }
          provider={activeEntry.driverKind}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        />
      ) : null}
    </div>
  );
}

export interface BotEditorDialogProps {
  readonly environmentId: EnvironmentId;
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly profile: BotProfile | null;
  readonly onClose: () => void;
}

export function BotEditorDialog({
  environmentId,
  environments,
  profile,
  onClose,
}: BotEditorDialogProps) {
  const gt = useGT();
  const upsertProfile = useAtomCommand(botClients.upsertProfile, { reportFailure: false });
  const providersByEnv = useEnvironmentProviders();
  const connectedEnvironments = environments.filter((env) => env.connection.phase === "connected");
  const [hostEnvironmentId, setHostEnvironmentId] = useState<EnvironmentId>(environmentId);
  const hostProviders = providersByEnv.get(hostEnvironmentId) ?? EMPTY_SERVER_PROVIDERS;
  const linkedEnvironments = useLinkedEnvironments(hostEnvironmentId);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState(profile?.name ?? "");
  const [initialAvatar] = useState<BotLivingAvatar | BotWinkfoldAvatar>(() =>
    profile?.avatar.kind === "winkfold"
      ? profile.avatar
      : toEditableLivingAvatar(profile?.avatar, profile?.name ?? "t3-bot"),
  );
  const [avatar, setAvatar] = useState(initialAvatar);
  const [previewState, setPreviewState] = useState<BotAvatarVisualState>("idle");
  const avatarStageRef = useRef<HTMLDivElement | null>(null);
  const [modelSelection, setModelSelection] = useState<ModelSelection>(() =>
    pickInitialModelSelection(hostProviders, profile?.defaultModelSelection),
  );
  const [maxRuntimeMode, setMaxRuntimeMode] = useState<RuntimeMode>(
    profile?.maxRuntimeMode ?? "full-access",
  );
  const [dispatchMachineId, setDispatchMachineId] = useState<string>(
    profile?.dispatchPolicy.defaultEnvironmentId ?? LOCAL_MACHINE_SENTINEL,
  );
  const [workerModelMode, setWorkerModelMode] = useState<"inherit" | "custom">(
    profile?.dispatchPolicy.workerModelSelection ? "custom" : "inherit",
  );
  const [workerModelSelection, setWorkerModelSelection] = useState<ModelSelection>(() =>
    pickInitialModelSelection(
      hostProviders,
      profile?.dispatchPolicy.workerModelSelection ?? profile?.defaultModelSelection,
    ),
  );
  const [systemPromptPrefix, setSystemPromptPrefix] = useState(profile?.systemPromptPrefix ?? "");

  const currentEnvironment = environments.find((env) => env.environmentId === hostEnvironmentId);
  const handleHostEnvironmentChange = (nextHostId: EnvironmentId) => {
    setHostEnvironmentId(nextHostId);
    if (dispatchMachineId === nextHostId) {
      setDispatchMachineId(LOCAL_MACHINE_SENTINEL);
    }
    const nextProviders = providersByEnv.get(nextHostId) ?? EMPTY_SERVER_PROVIDERS;
    const hasCurrentProvider = nextProviders.some(
      (entry) => entry.instanceId === modelSelection.instanceId && entry.enabled,
    );
    if (!hasCurrentProvider && nextProviders.length > 0) {
      const nextSelection = pickInitialModelSelection(nextProviders);
      setModelSelection(nextSelection);
      if (workerModelMode === "inherit") {
        setWorkerModelSelection(nextSelection);
      }
    }
  };
  const remoteMachineOptions = (() => {
    const byId = new Map<
      EnvironmentId,
      {
        readonly environmentId: EnvironmentId;
        readonly label: string;
        readonly env: EnvironmentPresentation | undefined;
      }
    >();
    for (const [linkedId, linkedLabel] of linkedEnvironments.entries()) {
      if (linkedId === hostEnvironmentId) continue;
      const env = environments.find((entry) => entry.environmentId === linkedId);
      byId.set(linkedId, { environmentId: linkedId, label: env?.label ?? linkedLabel, env });
    }
    for (const env of environments) {
      if (env.environmentId === hostEnvironmentId || byId.has(env.environmentId)) continue;
      byId.set(env.environmentId, {
        environmentId: env.environmentId,
        label: env.label,
        env,
      });
    }
    return [...byId.values()];
  })();
  const selectedMachineOption =
    dispatchMachineId === LOCAL_MACHINE_SENTINEL
      ? null
      : remoteMachineOptions.find((entry) => entry.environmentId === dispatchMachineId);
  const localMachineLabel = currentEnvironment
    ? `${gt`This machine`} (${currentEnvironment.label})`
    : gt`This machine`;

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || saving) return;
    setSaving(true);
    const result = await upsertProfile({
      environmentId: hostEnvironmentId,
      input: {
        ...(profile ? { id: profile.id } : {}),
        name: trimmedName,
        ...(!profile || avatar !== initialAvatar ? { avatar } : {}),
        defaultModelSelection: modelSelection,
        maxRuntimeMode,
        dispatchPolicy: {
          workerModelSelection: workerModelMode === "custom" ? workerModelSelection : null,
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
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not save bot`,
            description: String(squashAtomCommandFailure(result)),
          }),
        );
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: profile ? gt`Bot updated` : gt`Bot created`,
    });
    onClose();
  };

  const activePackAvatars =
    avatar.kind === "winkfold" ? WINKFOLD_PACK_POOL[avatar.variant] : BLOOM_AVATARS;
  const resolvedWinkfoldPreview =
    avatar.kind === "winkfold"
      ? resolveAvatar({
          variant: avatar.variant,
          name: avatar.seed,
          ...(avatar.avatarId ? { avatar: avatar.avatarId } : {}),
          shape: avatar.shape,
          ...(avatar.palette ? { colors: avatar.palette } : {}),
        })
      : null;

  const handleShuffleAvatar = () => {
    if (avatar.kind === "living") {
      setAvatar(
        shuffleLivingAvatar(
          avatar,
          `${name.trim() || "bot"}-${Math.random().toString(36).slice(2, 8)}`,
        ),
      );
      return;
    }
    const candidates = activePackAvatars.filter(
      (entry) => entry.id !== resolvedWinkfoldPreview?.id,
    );
    const pool = candidates.length > 0 ? candidates : activePackAvatars;
    const picked = pool[Math.floor(Math.random() * pool.length)];
    if (!picked) return;
    setAvatar({
      ...avatar,
      avatarId: picked.id,
      seed: picked.slug,
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{profile ? gt`Edit bot` : gt`New bot`}</DialogTitle>
        <DialogDescription>
          <T>
            Configure the bot's identity, chat model, thinking effort, and how it dispatches coding
            tasks.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <fieldset className="min-w-0 space-y-4" disabled={saving}>
          {connectedEnvironments.length > 1 ? (
            profile === null ? (
              <BotFormField
                hint={gt`Where this bot & its IM channels run`}
                htmlFor="bot-editor-host-machine"
                label={gt`Host machine`}
              >
                <Select
                  onValueChange={(value) => {
                    if (value) handleHostEnvironmentChange(value as EnvironmentId);
                  }}
                  value={hostEnvironmentId}
                >
                  <SelectTrigger id="bot-editor-host-machine" size="sm">
                    <SelectValue>
                      <span className="flex min-w-0 items-center gap-2">
                        <EnvironmentMachineIcon
                          className="size-4 shrink-0"
                          kind={resolveEnvironmentMachineKind(
                            currentEnvironment?.serverConfig ?? null,
                          )}
                        />
                        <span className="truncate">
                          {currentEnvironment?.label ?? hostEnvironmentId}
                        </span>
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {connectedEnvironments.map((env) => (
                      <SelectItem
                        key={env.environmentId}
                        label={env.label}
                        value={env.environmentId}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <EnvironmentMachineIcon
                            className="size-4 shrink-0"
                            kind={resolveEnvironmentMachineKind(env.serverConfig ?? null)}
                          />
                          <span className="truncate">{env.label}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </BotFormField>
            ) : (
              <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
                <EnvironmentMachineIcon
                  className="size-3.5 shrink-0"
                  kind={resolveEnvironmentMachineKind(currentEnvironment?.serverConfig ?? null)}
                />
                <span className="truncate">
                  <T>
                    Hosted on <Var>{currentEnvironment?.label ?? hostEnvironmentId}</Var>
                  </T>
                </span>
              </div>
            )
          ) : null}

          <div className="flex items-end gap-3">
            <div className="flex shrink-0 flex-col gap-1.5">
              <Label>
                <T>Avatar</T>
              </Label>
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      aria-label={gt`Customize bot avatar`}
                      className="overflow-visible [&_svg]:mx-0 [&_svg]:size-full"
                      size="icon-sm"
                      variant="outline"
                    />
                  }
                >
                  <BotAvatar
                    avatar={avatar}
                    interactive={false}
                    motion="off"
                    size={22}
                    state={previewState}
                  />
                </PopoverTrigger>
                <PopoverPopup align="start" className="w-80">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <ToggleGroup
                        aria-label={gt`Avatar engine`}
                        onValueChange={(values) => {
                          const next = values[0];
                          if (next === "living" && avatar.kind !== "living") {
                            setAvatar(toEditableLivingAvatar(avatar, name.trim() || "t3-bot"));
                          } else if (next === "winkfold" && avatar.kind !== "winkfold") {
                            setAvatar(toEditableWinkfoldAvatar(avatar, name.trim() || "t3-bot"));
                          }
                        }}
                        size="sm"
                        value={[avatar.kind]}
                      >
                        <Toggle value="living">
                          <T>Living</T>
                        </Toggle>
                        <Toggle value="winkfold">
                          <T>Classic</T>
                        </Toggle>
                      </ToggleGroup>
                      <Button
                        aria-label={gt`Randomize avatar`}
                        onClick={handleShuffleAvatar}
                        size="xs"
                        type="button"
                        variant="outline"
                      >
                        <ShuffleIcon className="size-3.5" />
                        <T>Shuffle</T>
                      </Button>
                    </div>

                    {avatar.kind === "living" ? (
                      <>
                        <div
                          className="flex flex-col items-center gap-1.5 rounded-xl border border-border/60 bg-muted/35 py-3"
                          ref={avatarStageRef}
                        >
                          <BotAvatar
                            avatar={avatar}
                            interactive
                            motion="always"
                            pointerContainerRef={avatarStageRef}
                            showAura
                            size={76}
                            state={previewState}
                          />
                          <span className="text-2xs text-muted-foreground">
                            <T>Move cursor or click to poke</T>
                          </span>
                        </div>

                        <div className="space-y-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            <T>Preview state</T>
                          </span>
                          <div className="grid grid-cols-4 gap-1">
                            {PREVIEW_STATES.map((stateOption) => {
                              const selected = previewState === stateOption;
                              return (
                                <button
                                  className={cn(
                                    "rounded-md border px-1.5 py-1 text-2xs font-medium transition-colors",
                                    selected
                                      ? "border-foreground bg-accent text-foreground"
                                      : "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                                  )}
                                  key={stateOption}
                                  onClick={() => setPreviewState(stateOption)}
                                  type="button"
                                >
                                  {avatarStateLabel(gt, stateOption)}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            <T>Shape</T>
                          </span>
                          {livingShapeOptions(avatar).map(
                            ({ choices, selected: current }, index) => (
                              <div
                                key={index === 0 ? "shapes" : "variants"}
                                className={
                                  index === 0
                                    ? "grid grid-cols-3 gap-1"
                                    : "grid grid-cols-2 gap-1 border-t border-border pt-2"
                                }
                              >
                                {choices.map((shape) => {
                                  const selected = current === shape;
                                  const label = livingShapeLabel(gt, shape, index === 0);
                                  return (
                                    <button
                                      className={cn(
                                        "flex items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-2xs font-medium transition-colors",
                                        selected
                                          ? "border-foreground bg-accent text-foreground"
                                          : "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                                      )}
                                      key={shape}
                                      aria-pressed={selected}
                                      onClick={() => setAvatar(withLivingShape(avatar, shape))}
                                      type="button"
                                    >
                                      <svg
                                        aria-hidden="true"
                                        className="size-3.5 shrink-0"
                                        viewBox="0 0 100 100"
                                      >
                                        <path
                                          d={getStaticShapePath(shape, 48)}
                                          fill="currentColor"
                                        />
                                      </svg>
                                      <span className="min-w-0 break-words">{label}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            ),
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            <T>Palette</T>
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {BOT_LIVING_PALETTES.map((paletteId) => {
                              const entry = getLivingAvatarPalette(paletteId);
                              const selected = avatar.palette === paletteId;
                              return (
                                <button
                                  aria-label={paletteId}
                                  className={cn(
                                    "relative size-6 overflow-hidden rounded-full border transition-transform hover:scale-105",
                                    selected
                                      ? "border-foreground ring-2 ring-ring"
                                      : "border-border/80",
                                  )}
                                  key={paletteId}
                                  onClick={() => setAvatar({ ...avatar, palette: paletteId })}
                                  style={{
                                    background: `radial-gradient(circle at 32% 28%, ${entry.light} 0%, ${entry.base} 58%, ${entry.deep} 100%)`,
                                  }}
                                  type="button"
                                />
                              );
                            })}
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center gap-3">
                          <BotAvatar
                            avatar={avatar}
                            interactive
                            motion="hover"
                            size={48}
                            state={previewState}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium text-foreground">
                              {resolvedWinkfoldPreview?.name ?? avatar.seed}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {winkfoldVariantLabel(gt, avatar.variant)}
                            </div>
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            <T>Style</T>
                          </span>
                          <div className="grid grid-cols-4 gap-1">
                            {BOT_WINKFOLD_VARIANTS.map((variant) => {
                              const selected = avatar.variant === variant;
                              return (
                                <button
                                  className={cn(
                                    "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                                    selected
                                      ? "border-foreground bg-accent text-foreground"
                                      : "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                                  )}
                                  key={variant}
                                  onClick={() => {
                                    const first = WINKFOLD_PACK_POOL[variant][0];
                                    setAvatar({
                                      ...avatar,
                                      variant,
                                      avatarId: first?.id ?? null,
                                      seed: first?.slug ?? avatar.seed,
                                    });
                                  }}
                                  type="button"
                                >
                                  {winkfoldVariantLabel(gt, variant)}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            <T>Character</T>
                          </span>
                          <div className="grid max-h-36 grid-cols-6 gap-1 overflow-y-auto pr-0.5">
                            {activePackAvatars.map((entry) => {
                              const candidate: BotWinkfoldAvatar = {
                                ...avatar,
                                avatarId: entry.id,
                                seed: entry.slug,
                              };
                              const selected = resolvedWinkfoldPreview?.id === entry.id;
                              return (
                                <button
                                  aria-label={entry.name}
                                  className={cn(
                                    "flex items-center justify-center rounded-lg border p-1 transition-colors hover:bg-accent",
                                    selected ? "border-foreground bg-accent" : "border-transparent",
                                  )}
                                  key={entry.id}
                                  onClick={() => setAvatar(candidate)}
                                  type="button"
                                >
                                  <BotAvatar
                                    avatar={candidate}
                                    interactive={false}
                                    motion="off"
                                    size={28}
                                  />
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            <T>Shape</T>
                          </span>
                          <div className="grid grid-cols-4 gap-1">
                            {BOT_WINKFOLD_SHAPES.map((shape) => {
                              const selected = avatar.shape === shape;
                              return (
                                <button
                                  className={cn(
                                    "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                                    selected
                                      ? "border-foreground bg-accent text-foreground"
                                      : "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                                  )}
                                  key={shape}
                                  onClick={() => setAvatar({ ...avatar, shape })}
                                  type="button"
                                >
                                  {winkfoldShapeLabel(gt, shape)}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <span className="text-xs font-medium text-muted-foreground">
                            <T>Palette</T>
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              aria-label={gt`Default palette`}
                              className={cn(
                                "rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors",
                                avatar.palette === null
                                  ? "border-foreground bg-accent text-foreground"
                                  : "border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                              )}
                              onClick={() => setAvatar({ ...avatar, palette: null })}
                              type="button"
                            >
                              <T>Default</T>
                            </button>
                            {BOT_WINKFOLD_PALETTES.map((paletteName) => {
                              const colors = PALETTES[paletteName];
                              const selected = avatar.palette === paletteName;
                              return (
                                <button
                                  aria-label={paletteName}
                                  className={cn(
                                    "relative size-6 overflow-hidden rounded-full border transition-transform hover:scale-105",
                                    selected
                                      ? "border-foreground ring-2 ring-ring"
                                      : "border-border/80",
                                  )}
                                  key={paletteName}
                                  onClick={() => setAvatar({ ...avatar, palette: paletteName })}
                                  style={{
                                    background: `conic-gradient(${colors[0]} 0deg 120deg, ${colors[1]} 120deg 240deg, ${colors[2]} 240deg 360deg)`,
                                  }}
                                  type="button"
                                />
                              );
                            })}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </PopoverPopup>
              </Popover>
            </div>

            <div className="min-w-0 flex-1">
              <BotFormField htmlFor="bot-editor-name" label={gt`Name`}>
                <Input
                  id="bot-editor-name"
                  onChange={(event) => setName(event.target.value)}
                  placeholder={gt`e.g. Oncall Assistant`}
                  size="sm"
                  value={name}
                />
              </BotFormField>
            </div>
          </div>

          <BotFormField
            hint={gt`Synced immediately to active chats`}
            label={gt`Model & thinking effort`}
          >
            <BotModelAndTraitsRow
              disabled={saving}
              environmentId={hostEnvironmentId}
              onChange={setModelSelection}
              providers={hostProviders}
              selection={modelSelection}
            />
          </BotFormField>

          <BotFormField htmlFor="bot-editor-runtime-mode" label={gt`Permission ceiling`}>
            <Select
              onValueChange={(value) => setMaxRuntimeMode(value as RuntimeMode)}
              value={maxRuntimeMode}
            >
              <SelectTrigger id="bot-editor-runtime-mode" size="sm">
                <SelectValue>{runtimeModeLabel(gt, maxRuntimeMode)}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                <SelectItem value="approval-required">
                  <T>Approval required</T>
                </SelectItem>
                <SelectItem value="auto-accept-edits">
                  <T>Auto-accept edits</T>
                </SelectItem>
                <SelectItem value="full-access">
                  <T>Full access</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          </BotFormField>

          <div className="space-y-3.5 border-t border-border/60 pt-3.5">
            <div className="space-y-0.5">
              <h3 className="text-sm font-medium text-foreground">
                <T>Dispatched coding tasks</T>
              </h3>
              <p className="text-xs text-muted-foreground">
                <T>
                  When this bot launches work in a code repository, it uses this machine and model.
                </T>
              </p>
            </div>

            <BotFormField htmlFor="bot-editor-machine" label={gt`Target machine`}>
              <Select
                onValueChange={(value) => {
                  if (value) setDispatchMachineId(value);
                }}
                value={dispatchMachineId}
              >
                <SelectTrigger id="bot-editor-machine" size="sm">
                  <SelectValue>
                    <span className="flex min-w-0 items-center gap-2">
                      <EnvironmentMachineIcon
                        className="size-4 shrink-0"
                        kind={resolveEnvironmentMachineKind(
                          (dispatchMachineId === LOCAL_MACHINE_SENTINEL
                            ? currentEnvironment?.serverConfig
                            : selectedMachineOption?.env?.serverConfig) ?? null,
                        )}
                      />
                      <span className="truncate">
                        {dispatchMachineId === LOCAL_MACHINE_SENTINEL
                          ? localMachineLabel
                          : (selectedMachineOption?.label ?? dispatchMachineId)}
                      </span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  <SelectItem label={localMachineLabel} value={LOCAL_MACHINE_SENTINEL}>
                    <span className="flex min-w-0 items-center gap-2">
                      <EnvironmentMachineIcon
                        className="size-4 shrink-0"
                        kind={resolveEnvironmentMachineKind(
                          currentEnvironment?.serverConfig ?? null,
                        )}
                      />
                      <span className="truncate">{localMachineLabel}</span>
                    </span>
                  </SelectItem>
                  {remoteMachineOptions.map((option) => (
                    <SelectItem
                      key={option.environmentId}
                      label={option.label}
                      value={option.environmentId}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <EnvironmentMachineIcon
                          className="size-4 shrink-0"
                          kind={resolveEnvironmentMachineKind(option.env?.serverConfig ?? null)}
                        />
                        <span className="truncate">{option.label}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </BotFormField>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>
                  <T>Coding worker model</T>
                </Label>
                <ToggleGroup
                  aria-label={gt`Coding worker model mode`}
                  onValueChange={(values) => {
                    const next = values[0];
                    if (next === "inherit" || next === "custom") {
                      setWorkerModelMode(next);
                    }
                  }}
                  size="sm"
                  value={[workerModelMode]}
                >
                  <Toggle value="inherit">
                    <T>Same as bot</T>
                  </Toggle>
                  <Toggle value="custom">
                    <T>Custom model</T>
                  </Toggle>
                </ToggleGroup>
              </div>
              {workerModelMode === "custom" ? (
                <BotModelAndTraitsRow
                  disabled={saving}
                  environmentId={hostEnvironmentId}
                  onChange={setWorkerModelSelection}
                  providers={hostProviders}
                  selection={workerModelSelection}
                />
              ) : null}
            </div>
          </div>

          <BotFormField
            hint={gt`Optional · Also reads SOUL.md & MEMORY.md`}
            htmlFor="bot-editor-instructions"
            label={gt`Extra instructions`}
          >
            <Textarea
              className="max-h-40 overflow-y-auto"
              id="bot-editor-instructions"
              onChange={(event) => setSystemPromptPrefix(event.target.value)}
              placeholder={gt`Optional role-specific instructions appended to this bot's workspace guide.`}
              rows={3}
              value={systemPromptPrefix}
            />
          </BotFormField>
        </fieldset>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button disabled={saving} size="sm" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button disabled={saving || !name.trim()} onClick={() => void handleSubmit()} size="sm">
          {profile ? gt`Save bot` : gt`Create bot`}
        </Button>
      </DialogFooter>
    </>
  );
}
