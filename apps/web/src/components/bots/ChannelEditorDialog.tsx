import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BotChannel,
  BotChannelKind,
  BotId,
  BotProfile,
  BotUpsertChannelInput,
  EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { botClients } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { BotFormField } from "./BotProfileDialog";
import { BOT_CHANNEL_PLUGINS, getChannelPlugin } from "./channelPlugins/registry";

const CHANNEL_PLUGIN_FORM_ID = "bot-channel-plugin-form";

export interface ChannelEditorBotOption {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string | undefined;
  readonly profile: BotProfile;
}

export interface ChannelEditorDialogProps {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<ChannelEditorBotOption>;
  readonly initialBotId: BotId;
  readonly channel: BotChannel | null;
  readonly onClose: () => void;
}

export function ChannelEditorDialog({
  environmentId,
  bots,
  initialBotId,
  channel,
  onClose,
}: ChannelEditorDialogProps) {
  const gt = useGT();
  const messages = useMessages();
  const upsertChannel = useAtomCommand(botClients.upsertChannel, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const [canSubmit, setCanSubmit] = useState(channel !== null);
  const [selectedBotKey, setSelectedBotKey] = useState<string>(
    `${environmentId}:${channel?.botId ?? initialBotId}`,
  );
  const [selectedKind, setSelectedKind] = useState<BotChannelKind>(
    channel?.kind ?? BOT_CHANNEL_PLUGINS[0]?.kind ?? "feishu",
  );

  const activePlugin = getChannelPlugin(selectedKind) ?? BOT_CHANNEL_PLUGINS[0];
  const selectedBotOption =
    bots.find((entry) => `${entry.environmentId}:${entry.profile.id}` === selectedBotKey) ??
    bots.find((entry) => entry.profile.id === (channel?.botId ?? initialBotId)) ??
    bots[0];
  const activeEnvironmentId = selectedBotOption?.environmentId ?? environmentId;
  const botId = selectedBotOption?.profile.id ?? channel?.botId ?? initialBotId;
  const showEnvLabel = new Set(bots.map((entry) => entry.environmentId)).size > 1;

  const handlePluginSubmit = async (input: BotUpsertChannelInput) => {
    if (saving) return;
    setSaving(true);
    const result = await upsertChannel({ environmentId: activeEnvironmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not save channel`,
            description: String(squashAtomCommandFailure(result)),
          }),
        );
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: channel ? gt`Channel updated` : gt`Channel connected`,
    });
    onClose();
  };

  const PluginEditor = activePlugin?.Editor;
  const ActivePluginIcon = activePlugin?.icon;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{channel ? gt`Edit channel` : gt`Add channel`}</DialogTitle>
        <DialogDescription>
          {activePlugin ? (
            messages(activePlugin.description)
          ) : (
            <T>Connect an external messaging channel plugin to this bot.</T>
          )}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <fieldset className="min-w-0 space-y-4" disabled={saving}>
          <div className="grid gap-3 sm:grid-cols-2">
            <BotFormField htmlFor="bot-channel-bot" label={gt`Bot`}>
              <Select
                disabled={channel !== null}
                onValueChange={(value) => {
                  if (value) setSelectedBotKey(value);
                }}
                value={selectedBotKey}
              >
                <SelectTrigger id="bot-channel-bot" size="sm">
                  <SelectValue>
                    {selectedBotOption
                      ? showEnvLabel && selectedBotOption.environmentLabel
                        ? `${selectedBotOption.profile.name} (${selectedBotOption.environmentLabel})`
                        : selectedBotOption.profile.name
                      : botId}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {bots.map((entry) => {
                    const key = `${entry.environmentId}:${entry.profile.id}`;
                    const label =
                      showEnvLabel && entry.environmentLabel
                        ? `${entry.profile.name} (${entry.environmentLabel})`
                        : entry.profile.name;
                    return (
                      <SelectItem key={key} label={label} value={key}>
                        {label}
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            </BotFormField>

            <BotFormField htmlFor="bot-channel-plugin" label={gt`Channel plugin`}>
              <Select
                disabled={channel !== null || BOT_CHANNEL_PLUGINS.length <= 1}
                onValueChange={(value) => {
                  if (value) {
                    setSelectedKind(value as BotChannelKind);
                    setCanSubmit(false);
                  }
                }}
                value={selectedKind}
              >
                <SelectTrigger id="bot-channel-plugin" size="sm">
                  <SelectValue>
                    <span className="flex min-w-0 items-center gap-2">
                      {ActivePluginIcon ? <ActivePluginIcon className="size-3.5 shrink-0" /> : null}
                      <span className="truncate">
                        {activePlugin ? messages(activePlugin.label) : selectedKind}
                      </span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {BOT_CHANNEL_PLUGINS.map((plugin) => {
                    const Icon = plugin.icon;
                    const pluginLabel = messages(plugin.label);
                    return (
                      <SelectItem key={plugin.kind} label={pluginLabel} value={plugin.kind}>
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon className="size-3.5 shrink-0" />
                          <span className="truncate">{pluginLabel}</span>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            </BotFormField>
          </div>

          {PluginEditor ? (
            <PluginEditor
              botId={botId}
              channel={channel}
              formId={CHANNEL_PLUGIN_FORM_ID}
              key={`${selectedKind}:${channel?.id ?? "new"}`}
              onCanSubmitChange={setCanSubmit}
              onSubmit={handlePluginSubmit}
              saving={saving}
            />
          ) : null}
        </fieldset>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button disabled={saving} size="sm" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          disabled={saving || !canSubmit}
          form={CHANNEL_PLUGIN_FORM_ID}
          size="sm"
          type="submit"
        >
          {channel ? gt`Save channel` : gt`Connect channel`}
        </Button>
      </DialogFooter>
    </>
  );
}
