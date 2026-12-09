import type { BotChannel, FeishuChannelConfig } from "@t3tools/contracts";
import { msg, T, useGT } from "gt-react";
import { MessageSquareShareIcon } from "lucide-react";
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
  policy: FeishuChannelConfig["accessPolicy"],
): string {
  return policy === "allowlist_only" ? gt`Allowlist only` : gt`Pairing approval`;
}

function domainLabel(gt: ReturnType<typeof useGT>, domain: FeishuChannelConfig["domain"]): string {
  return domain === "lark" ? gt`Lark (International)` : gt`Feishu (China)`;
}

function FeishuChannelEditor({
  formId,
  botId,
  channel,
  saving,
  onCanSubmitChange,
  onSubmit,
}: BotChannelPluginEditorProps) {
  const gt = useGT();
  const existingFeishu = channel?.config.kind === "feishu" ? channel.config : null;
  const hasSavedSecret = Boolean(existingFeishu?.hasAppSecret);

  const [name, setName] = useState(channel?.name ?? "Feishu");
  const [appId, setAppId] = useState(existingFeishu?.appId ?? "");
  const [appSecret, setAppSecret] = useState("");
  const [domain, setDomain] = useState<FeishuChannelConfig["domain"]>(
    existingFeishu?.domain ?? "feishu",
  );
  const [accessPolicy, setAccessPolicy] = useState<FeishuChannelConfig["accessPolicy"]>(
    existingFeishu?.accessPolicy ?? "pairing_allowlist",
  );
  const [groupRequireMention, setGroupRequireMention] = useState(
    existingFeishu?.groupRequireMention ?? true,
  );

  const reportValid = (nextAppId: string, nextSecret: string) => {
    onCanSubmitChange(
      nextAppId.trim().length > 0 && (hasSavedSecret || nextSecret.trim().length > 0),
    );
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !appId.trim() || (!hasSavedSecret && !appSecret.trim())) return;
    void onSubmit({
      ...(channel ? { id: channel.id } : {}),
      botId,
      name: name.trim() || "Feishu",
      enabled: channel?.enabled ?? true,
      config: {
        kind: "feishu",
        appId: appId.trim(),
        domain,
        connectionMode: existingFeishu?.connectionMode ?? "long_connection",
        accessPolicy,
        allowedUserIds: existingFeishu?.allowedUserIds ?? [],
        allowedChatIds: existingFeishu?.allowedChatIds ?? [],
        groupRequireMention,
        groupMaxRuntimeMode: existingFeishu?.groupMaxRuntimeMode ?? "approval-required",
        groupContextMessages: existingFeishu?.groupContextMessages ?? 15,
        groupApprovalRouting: existingFeishu?.groupApprovalRouting ?? "owner_dm",
        enableVoiceTranscription: existingFeishu?.enableVoiceTranscription ?? true,
        mirrorClientTurns: existingFeishu?.mirrorClientTurns ?? true,
        busyMessageMode: existingFeishu?.busyMessageMode ?? "queue",
        hasAppSecret: existingFeishu?.hasAppSecret ?? true,
        hasEncryptKey: existingFeishu?.hasEncryptKey ?? false,
      },
      ...(appSecret.trim() ? { feishuSecrets: { appSecret: appSecret.trim() } } : {}),
    });
  };

  return (
    <form className="space-y-4" id={formId} onSubmit={handleSubmit}>
      <PluginField htmlFor="feishu-channel-name" label={gt`Channel name`}>
        <Input
          id="feishu-channel-name"
          onChange={(event) => setName(event.target.value)}
          placeholder={gt`e.g. Engineering Feishu`}
          size="sm"
          value={name}
        />
      </PluginField>

      <div className="grid gap-3 sm:grid-cols-2">
        <PluginField htmlFor="feishu-channel-app-id" label={gt`App ID`}>
          <Input
            id="feishu-channel-app-id"
            onChange={(event) => {
              const next = event.target.value;
              setAppId(next);
              reportValid(next, appSecret);
            }}
            placeholder="cli_xxxxxxxx"
            size="sm"
            value={appId}
          />
        </PluginField>
        <PluginField
          hint={hasSavedSecret ? gt`Leave blank to keep` : undefined}
          htmlFor="feishu-channel-app-secret"
          label={gt`App Secret`}
        >
          <Input
            id="feishu-channel-app-secret"
            onChange={(event) => {
              const next = event.target.value;
              setAppSecret(next);
              reportValid(appId, next);
            }}
            placeholder={hasSavedSecret ? "••••••••" : gt`Stored encrypted`}
            size="sm"
            type="password"
            value={appSecret}
          />
        </PluginField>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <PluginField htmlFor="feishu-channel-domain" label={gt`Platform`}>
          <Select
            onValueChange={(value) => setDomain(value as FeishuChannelConfig["domain"])}
            value={domain}
          >
            <SelectTrigger id="feishu-channel-domain" size="sm">
              <SelectValue>{domainLabel(gt, domain)}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value="feishu">
                <T>Feishu (China)</T>
              </SelectItem>
              <SelectItem value="lark">
                <T>Lark (International)</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </PluginField>

        <PluginField htmlFor="feishu-channel-access" label={gt`Direct messages`}>
          <Select
            onValueChange={(value) => setAccessPolicy(value as FeishuChannelConfig["accessPolicy"])}
            value={accessPolicy}
          >
            <SelectTrigger id="feishu-channel-access" size="sm">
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

      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor="feishu-group-mention">
            <T>Require @mention in groups</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>Only reply in group chats when explicitly mentioned.</T>
          </p>
        </div>
        <Switch
          checked={groupRequireMention}
          id="feishu-group-mention"
          onCheckedChange={setGroupRequireMention}
        />
      </div>
    </form>
  );
}

export const feishuChannelPlugin: BotChannelPlugin = {
  kind: "feishu",
  label: msg`Feishu / Lark`,
  description: msg`Long Connection WebSocket (no public webhook or port forwarding required)`,
  icon: MessageSquareShareIcon,
  summarizeConfig: (channel: BotChannel) =>
    channel.config.kind === "feishu" ? channel.config.appId : null,
  Editor: FeishuChannelEditor,
};
