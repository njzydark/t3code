import type { BotChannel, TelegramChannelConfig } from "@t3tools/contracts";
import { msg, T, useGT } from "gt-react";
import { SendIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import type { BotChannelPlugin, BotChannelPluginEditorProps } from "./types";

function PluginField({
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

function accessPolicyLabel(
  gt: ReturnType<typeof useGT>,
  policy: TelegramChannelConfig["accessPolicy"],
): string {
  return policy === "allowlist_only" ? gt`Allowlist only` : gt`Pairing approval`;
}

function TelegramChannelEditor({
  formId,
  botId,
  channel,
  saving,
  onCanSubmitChange,
  onSubmit,
}: BotChannelPluginEditorProps) {
  const gt = useGT();
  const existing = channel?.config.kind === "telegram" ? channel.config : null;
  const hasSavedToken = Boolean(existing?.hasBotToken);

  const [name, setName] = useState(channel?.name ?? "Telegram");
  const [botToken, setBotToken] = useState("");
  const [botUsername, setBotUsername] = useState(existing?.botUsername ?? "");
  const [apiBaseUrl, setApiBaseUrl] = useState(existing?.apiBaseUrl ?? "");
  const [accessPolicy, setAccessPolicy] = useState<TelegramChannelConfig["accessPolicy"]>(
    existing?.accessPolicy ?? "pairing_allowlist",
  );
  const [groupRequireMention, setGroupRequireMention] = useState(
    existing?.groupRequireMention ?? true,
  );

  const reportValid = (nextToken: string) => {
    onCanSubmitChange(hasSavedToken || nextToken.trim().length > 0);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || (!hasSavedToken && !botToken.trim())) return;
    void onSubmit({
      ...(channel ? { id: channel.id } : {}),
      botId,
      name: name.trim() || "Telegram",
      enabled: channel?.enabled ?? true,
      config: {
        kind: "telegram",
        botUsername: botUsername.trim().replace(/^@/u, "") || null,
        apiBaseUrl: apiBaseUrl.trim() || null,
        accessPolicy,
        allowedUserIds: existing?.allowedUserIds ?? [],
        allowedChatIds: existing?.allowedChatIds ?? [],
        groupRequireMention,
        groupMaxRuntimeMode: existing?.groupMaxRuntimeMode ?? "approval-required",
        groupApprovalRouting: existing?.groupApprovalRouting ?? "owner_dm",
        mirrorClientTurns: existing?.mirrorClientTurns ?? true,
        busyMessageMode: existing?.busyMessageMode ?? "queue",
        hasBotToken: existing?.hasBotToken ?? true,
      },
      ...(botToken.trim() ? { telegramSecrets: { botToken: botToken.trim() } } : {}),
    });
  };

  return (
    <form className="space-y-4" id={formId} onSubmit={handleSubmit}>
      <PluginField htmlFor="telegram-channel-name" label={gt`Channel name`}>
        <Input
          id="telegram-channel-name"
          onChange={(event) => setName(event.target.value)}
          placeholder={gt`e.g. Personal Telegram`}
          size="sm"
          value={name}
        />
      </PluginField>

      <PluginField
        hint={hasSavedToken ? gt`Leave blank to keep` : gt`From @BotFather`}
        htmlFor="telegram-channel-token"
        label={gt`Bot token`}
      >
        <Input
          id="telegram-channel-token"
          onChange={(event) => {
            const next = event.target.value;
            setBotToken(next);
            reportValid(next);
          }}
          placeholder={hasSavedToken ? "••••••••" : "123456:ABC-DEF..."}
          size="sm"
          type="password"
          value={botToken}
        />
      </PluginField>

      <div className="grid gap-3 sm:grid-cols-2">
        <PluginField
          hint={gt`Optional · Auto-detected`}
          htmlFor="telegram-channel-username"
          label={gt`Bot username`}
        >
          <Input
            id="telegram-channel-username"
            onChange={(event) => setBotUsername(event.target.value)}
            placeholder="my_t3_bot"
            size="sm"
            value={botUsername}
          />
        </PluginField>

        <PluginField htmlFor="telegram-channel-access" label={gt`Direct messages`}>
          <Select
            onValueChange={(value) =>
              setAccessPolicy(value as TelegramChannelConfig["accessPolicy"])
            }
            value={accessPolicy}
          >
            <SelectTrigger id="telegram-channel-access" size="sm">
              <SelectValue>{accessPolicyLabel(gt, accessPolicy)}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value="pairing_allowlist">
                <T>Pairing approval</T>
              </SelectItem>
              <SelectItem value="allowlist_only">
                <T>Allowlist only</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </PluginField>
      </div>

      <PluginField
        hint={gt`Optional · Custom Bot API proxy`}
        htmlFor="telegram-channel-base-url"
        label={gt`API base URL`}
      >
        <Input
          id="telegram-channel-base-url"
          onChange={(event) => setApiBaseUrl(event.target.value)}
          placeholder="https://api.telegram.org"
          size="sm"
          value={apiBaseUrl}
        />
      </PluginField>

      <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            <T>Require @mention in groups</T>
          </div>
          <div className="text-xs text-muted-foreground">
            <T>Only respond in group chats when the bot is explicitly mentioned or replied to.</T>
          </div>
        </div>
        <Switch checked={groupRequireMention} onCheckedChange={setGroupRequireMention} />
      </div>
    </form>
  );
}

export const telegramChannelPlugin: BotChannelPlugin = {
  kind: "telegram",
  label: msg("Telegram"),
  description: msg("Uses Telegram Bot API long polling (no public webhook URL required)."),
  icon: SendIcon,
  summarizeConfig: (channel: BotChannel) =>
    channel.config.kind === "telegram" && channel.config.botUsername
      ? `@${channel.config.botUsername}`
      : null,
  Editor: TelegramChannelEditor,
};
