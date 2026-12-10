import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BotChannel,
  type BotChannelId,
  type BotChannelStatus,
  type BotId,
  type BotProfile,
  type EnvironmentId,
  type ModelSelection,
  resolveEnvironmentMachineKind,
  type ServerProvider,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlugZapIcon,
  PlusIcon,
  RadioIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotEditorDialog, runtimeModeLabel } from "./BotProfileDialog";
import { ChannelEditorDialog } from "./ChannelEditorDialog";
import { getChannelPlugin } from "./channelPlugins/registry";

function channelStatusBadgeVariant(
  state: BotChannelStatus["state"] | undefined,
): "success" | "warning" | "error" | "secondary" {
  if (state === "connected") return "success";
  if (state === "connecting" || state === "reconnecting") return "warning";
  if (state === "error") return "error";
  return "secondary";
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

function extractEffortValue(selection: ModelSelection | null | undefined): string | null {
  const opt = selection?.options?.find(
    (entry) =>
      typeof entry.value === "string" &&
      (entry.id === "reasoningEffort" || entry.id === "effort" || entry.id === "thought_level"),
  );
  return typeof opt?.value === "string" && opt.value.length > 0 ? opt.value : null;
}

function formatModelSummary(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  const modelEntry = provider?.models.find((entry) => entry.slug === selection.model);
  const modelName = getDisplayModelName(
    modelEntry
      ? { slug: modelEntry.slug, name: modelEntry.name }
      : { slug: selection.model, name: selection.model },
  );
  const providerName = provider?.displayName ?? selection.instanceId;
  const effort = extractEffortValue(selection);
  return effort ? `${providerName} · ${modelName} (${effort})` : `${providerName} · ${modelName}`;
}

export function BotsSettingsPanel() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const primaryEnvId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const connectedEnvironments = environments.filter((env) => env.connection.phase === "connected");
  const targetEnvId: EnvironmentId | null =
    primaryEnvId ?? connectedEnvironments[0]?.environmentId ?? null;
  const providersByEnv = useEnvironmentProviders();
  const showHostMachine = connectedEnvironments.length > 1;

  const state = useAtomValue(botClients.aggregated);
  const deleteProfile = useAtomCommand(botClients.deleteProfile, { reportFailure: false });
  const deleteChannel = useAtomCommand(botClients.deleteChannel, { reportFailure: false });
  const setChannelEnabled = useAtomCommand(botClients.setChannelEnabled, { reportFailure: false });
  const testChannel = useAtomCommand(botClients.testChannel, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });
  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });

  const [botDialogState, setBotDialogState] = useState<
    | { readonly open: false }
    | {
        readonly open: true;
        readonly environmentId: EnvironmentId;
        readonly profile: BotProfile | null;
      }
  >({ open: false });

  const [channelDialogState, setChannelDialogState] = useState<
    | { readonly open: false }
    | {
        readonly open: true;
        readonly environmentId: EnvironmentId;
        readonly initialBotId: BotId;
        readonly channel: BotChannel | null;
      }
  >({ open: false });

  const [testingChannelId, setTestingChannelId] = useState<BotChannelId | null>(null);

  const envById = new Map(environments.map((env) => [env.environmentId, env] as const));
  const envLabelById = new Map<EnvironmentId, string>(
    environments.map((env) => [env.environmentId, env.label] as const),
  );

  const allChannels = state.bots.flatMap((bot) =>
    bot.channels.map((entry) => ({
      environmentId: bot.environmentId,
      botName: bot.profile.name,
      channel: entry.channel,
      status: entry.status,
    })),
  );

  const handleOpenChat = async (environmentId: EnvironmentId, botId: BotId) => {
    const res = await openMainThread({ environmentId, input: { botId } });
    if (res._tag === "Success") {
      useSidebarWorkspaceModeStore.getState().setMode("bot");
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, res.value.threadId)),
      });
    } else if (!isAtomCommandInterrupted(res)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not open bot chat`,
          description: String(squashAtomCommandFailure(res)),
        }),
      );
    }
  };

  const handleDeleteBot = async (environmentId: EnvironmentId, profile: BotProfile) => {
    const message = `${gt`Delete "${{ name: profile.name }}"?`}\n${gt`Its channels will be disconnected and its workspace will be removed.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    const res = await deleteProfile({ environmentId, input: { id: profile.id } });
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not delete bot`,
          description: String(squashAtomCommandFailure(res)),
        }),
      );
    }
  };

  const handleDeleteChannel = async (environmentId: EnvironmentId, channel: BotChannel) => {
    const message = `${gt`Disconnect "${{ name: channel.name }}"?`}\n${gt`Stored channel credentials will be removed.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    const res = await deleteChannel({ environmentId, input: { id: channel.id } });
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not remove channel`,
          description: String(squashAtomCommandFailure(res)),
        }),
      );
    }
  };

  const handleTestChannel = async (environmentId: EnvironmentId, channelId: BotChannelId) => {
    setTestingChannelId(channelId);
    const res = await testChannel({ environmentId, input: { id: channelId } });
    setTestingChannelId(null);
    if (res._tag === "Success") {
      toastManager.add({
        type: res.value.ok ? "success" : "error",
        title: res.value.ok ? gt`Connection verified` : gt`Connection failed`,
        description: res.value.detail,
      });
    } else if (!isAtomCommandInterrupted(res)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Connection test failed`,
          description: String(squashAtomCommandFailure(res)),
        }),
      );
    }
  };

  const defaultChannelTarget =
    state.bots.find((entry) => entry.environmentId === targetEnvId) ?? state.bots[0] ?? null;
  const channelBotOptions = state.bots.map((entry) => ({
    environmentId: entry.environmentId,
    environmentLabel: envLabelById.get(entry.environmentId),
    profile: entry.profile,
  }));

  return (
    <SettingsPageContainer>
      <SettingsSection
        description={
          <T>
            Persistent assistants with their own workspace (SOUL.md, IDENTITY.md, MEMORY.md) that
            chat directly in T3 Bot or over IM channels and dispatch coding work across machines.
          </T>
        }
        headerAction={
          targetEnvId ? (
            <Button
              onClick={() =>
                setBotDialogState({ open: true, environmentId: targetEnvId, profile: null })
              }
              size="sm"
            >
              <PlusIcon className="size-3.5" />
              <T>New bot</T>
            </Button>
          ) : null
        }
        id="bots-profiles"
        title={gt`Bots`}
      >
        {state.bots.length === 0 ? (
          <SettingsRow
            description={gt`Create a bot to start chatting in T3 Bot or connect messaging channel plugins.`}
            title={gt`No bots yet`}
          />
        ) : (
          state.bots.map(({ environmentId, profile, channels, dispatchedThreads }) => {
            const envProviders = providersByEnv.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
            const hostEnv = envById.get(environmentId);
            const hostLabel = hostEnv?.label ?? String(environmentId);
            const connectedCount = channels.filter(
              (entry) => entry.status?.state === "connected",
            ).length;
            const runningDispatched = dispatchedThreads.filter(
              (task) => task.status === "running",
            ).length;
            const machineLabel: string = profile.dispatchPolicy.defaultEnvironmentId
              ? (envLabelById.get(profile.dispatchPolicy.defaultEnvironmentId) ??
                profile.dispatchPolicy.defaultEnvironmentId)
              : showHostMachine
                ? hostLabel
                : gt`This machine`;
            const workerSummary: string = profile.dispatchPolicy.workerModelSelection
              ? formatModelSummary(profile.dispatchPolicy.workerModelSelection, envProviders)
              : gt`Same model`;

            return (
              <SettingsRow
                control={
                  <div className="flex items-center gap-1.5">
                    <Button
                      onClick={() => void handleOpenChat(environmentId, profile.id)}
                      size="xs"
                      variant="outline"
                    >
                      <MessageSquareIcon className="size-3.5" />
                      <T>Chat</T>
                    </Button>
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            aria-label={gt`Actions for ${{ name: profile.name }}`}
                            size="icon-sm"
                            variant="ghost"
                          />
                        }
                      >
                        <MoreHorizontalIcon className="size-4" />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem
                          onClick={() => setBotDialogState({ open: true, environmentId, profile })}
                        >
                          <PencilIcon />
                          <T>Edit</T>
                        </MenuItem>
                        <MenuItem
                          onClick={() =>
                            setChannelDialogState({
                              open: true,
                              environmentId,
                              initialBotId: profile.id,
                              channel: null,
                            })
                          }
                        >
                          <PlugZapIcon />
                          <T>Add channel</T>
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem
                          onClick={() => void handleDeleteBot(environmentId, profile)}
                          variant="destructive"
                        >
                          <Trash2Icon />
                          <T>Delete</T>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </div>
                }
                description={
                  <span>
                    {formatModelSummary(profile.defaultModelSelection, envProviders)} ·{" "}
                    {runtimeModeLabel(gt, profile.maxRuntimeMode)}
                  </span>
                }
                key={`${environmentId}:${profile.id}`}
                status={
                  <div className="flex flex-wrap items-center gap-2">
                    {showHostMachine ? (
                      <Badge size="sm" variant="secondary">
                        <EnvironmentMachineIcon
                          className="size-3"
                          kind={resolveEnvironmentMachineKind(hostEnv?.serverConfig ?? null)}
                        />
                        {hostLabel}
                      </Badge>
                    ) : null}
                    <Badge size="sm" variant={connectedCount > 0 ? "success" : "secondary"}>
                      <RadioIcon className="size-3" />
                      {channels.length === 0 ? (
                        <T>App only</T>
                      ) : (
                        <T>
                          <Var>{connectedCount}</Var>/<Var>{channels.length}</Var> online
                        </T>
                      )}
                    </Badge>
                    <span>
                      <T>
                        Dispatches to <Var>{machineLabel}</Var> (<Var>{workerSummary}</Var>)
                      </T>
                    </span>
                    {runningDispatched > 0 ? (
                      <Badge size="sm" variant="info">
                        <T>
                          <Var>{runningDispatched}</Var> running
                        </T>
                      </Badge>
                    ) : null}
                  </div>
                }
                title={
                  <span className="flex items-center gap-2">
                    <BotAvatar avatar={profile.avatar} className="shrink-0" size={24} />
                    <span>{profile.name}</span>
                  </span>
                }
              />
            );
          })
        )}
      </SettingsSection>

      {state.bots.length > 0 ? (
        <SettingsSection
          description={<T>Connect external messaging platforms through channel plugins.</T>}
          headerAction={
            defaultChannelTarget ? (
              <Button
                onClick={() =>
                  setChannelDialogState({
                    open: true,
                    environmentId: defaultChannelTarget.environmentId,
                    initialBotId: defaultChannelTarget.profile.id,
                    channel: null,
                  })
                }
                size="sm"
                variant="outline"
              >
                <PlusIcon className="size-3.5" />
                <T>Add channel</T>
              </Button>
            ) : null
          }
          id="bots-channels"
          title={gt`Channels`}
        >
          {allChannels.length === 0 ? (
            <SettingsRow
              description={gt`Your bots work inside T3 Bot without any external channel. Add a channel plugin whenever you want to chat from IM.`}
              title={gt`No external channels connected`}
            />
          ) : (
            allChannels.map(({ environmentId, botName, channel, status }) => {
              const plugin = getChannelPlugin(channel.kind);
              const configSummary = plugin?.summarizeConfig(channel) ?? null;
              return (
                <SettingsRow
                  control={
                    <div className="flex items-center gap-2">
                      <Switch
                        aria-label={gt`Enable ${{ name: channel.name }}`}
                        checked={channel.enabled}
                        onCheckedChange={(enabled) =>
                          void setChannelEnabled({
                            environmentId,
                            input: { id: channel.id, enabled },
                          })
                        }
                      />
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              aria-label={gt`Actions for ${{ name: channel.name }}`}
                              size="icon-sm"
                              variant="ghost"
                            />
                          }
                        >
                          <MoreHorizontalIcon className="size-4" />
                        </MenuTrigger>
                        <MenuPopup align="end">
                          <MenuItem
                            disabled={testingChannelId === channel.id}
                            onClick={() => void handleTestChannel(environmentId, channel.id)}
                          >
                            <PlugZapIcon />
                            <T>Test connection</T>
                          </MenuItem>
                          {plugin ? (
                            <MenuItem
                              onClick={() =>
                                setChannelDialogState({
                                  open: true,
                                  environmentId,
                                  initialBotId: channel.botId,
                                  channel,
                                })
                              }
                            >
                              <PencilIcon />
                              <T>Edit</T>
                            </MenuItem>
                          ) : null}
                          <MenuSeparator />
                          <MenuItem
                            onClick={() => void handleDeleteChannel(environmentId, channel)}
                            variant="destructive"
                          >
                            <Trash2Icon />
                            <T>Remove</T>
                          </MenuItem>
                        </MenuPopup>
                      </Menu>
                    </div>
                  }
                  description={
                    <span>
                      {botName}
                      {showHostMachine && envLabelById.has(environmentId)
                        ? ` · ${envLabelById.get(environmentId)}`
                        : ""}
                      {plugin ? ` · ${messages(plugin.label)}` : ""}
                      {configSummary ? ` · ${configSummary}` : ""}
                    </span>
                  }
                  key={channel.id}
                  status={
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge size="sm" variant={channelStatusBadgeVariant(status?.state)}>
                        {channelStatusLabel(gt, status?.state)}
                      </Badge>
                      {status && status.activeBindingCount > 0 ? (
                        <span>
                          <T>
                            <Var>{status.activeBindingCount}</Var> active chats
                          </T>
                        </span>
                      ) : null}
                      {status?.lastError ? (
                        <span className="text-destructive">{status.lastError}</span>
                      ) : null}
                    </div>
                  }
                  title={channel.name}
                />
              );
            })
          )}
        </SettingsSection>
      ) : null}

      {state.pendingPairings.length > 0 || state.pendingEscalations.length > 0 ? (
        <SettingsSection id="bots-approvals" title={gt`Pending approvals`}>
          {state.pendingPairings.map(({ environmentId, pairing, channelName }) => (
            <SettingsRow
              control={
                <div className="flex items-center gap-1.5">
                  <Button
                    onClick={() =>
                      void resolvePairing({
                        environmentId,
                        input: { id: pairing.id, decision: "approve" },
                      })
                    }
                    size="xs"
                  >
                    <CheckIcon className="size-3.5" />
                    <T>Approve</T>
                  </Button>
                  <Button
                    onClick={() =>
                      void resolvePairing({
                        environmentId,
                        input: { id: pairing.id, decision: "reject" },
                      })
                    }
                    size="xs"
                    variant="ghost"
                  >
                    <XIcon className="size-3.5" />
                    <T>Reject</T>
                  </Button>
                </div>
              }
              description={gt`Pairing code ${{ code: pairing.code }} via ${{ channel: channelName }}`}
              key={pairing.id}
              title={pairing.displayName ?? pairing.externalId}
            />
          ))}
          {state.pendingEscalations.map(({ environmentId, escalation, botName }) => (
            <SettingsRow
              control={
                <div className="flex items-center gap-1.5">
                  <Button
                    onClick={() =>
                      void resolveEscalation({
                        environmentId,
                        input: { id: escalation.id, decision: "approve" },
                      })
                    }
                    size="xs"
                  >
                    <CheckIcon className="size-3.5" />
                    <T>Approve</T>
                  </Button>
                  <Button
                    onClick={() =>
                      void resolveEscalation({
                        environmentId,
                        input: { id: escalation.id, decision: "reject" },
                      })
                    }
                    size="xs"
                    variant="ghost"
                  >
                    <XIcon className="size-3.5" />
                    <T>Reject</T>
                  </Button>
                </div>
              }
              description={escalation.summary}
              key={escalation.id}
              title={botName}
            />
          ))}
        </SettingsSection>
      ) : null}

      <Dialog
        onOpenChange={(open) => {
          if (!open) setBotDialogState({ open: false });
        }}
        open={botDialogState.open}
      >
        <DialogPopup className="max-w-lg">
          {botDialogState.open ? (
            <BotEditorDialog
              environmentId={botDialogState.environmentId}
              environments={environments}
              key={botDialogState.profile?.id ?? "new-bot"}
              onClose={() => setBotDialogState({ open: false })}
              profile={botDialogState.profile}
            />
          ) : null}
        </DialogPopup>
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          if (!open) setChannelDialogState({ open: false });
        }}
        open={channelDialogState.open}
      >
        <DialogPopup className="max-w-lg">
          {channelDialogState.open ? (
            <ChannelEditorDialog
              bots={channelBotOptions}
              channel={channelDialogState.channel}
              environmentId={channelDialogState.environmentId}
              initialBotId={channelDialogState.initialBotId}
              key={channelDialogState.channel?.id ?? `new-ch:${channelDialogState.initialBotId}`}
              onClose={() => setChannelDialogState({ open: false })}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </SettingsPageContainer>
  );
}
