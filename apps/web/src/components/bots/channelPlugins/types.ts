import type { BotChannel, BotChannelKind, BotId, BotUpsertChannelInput } from "@t3tools/contracts";
import type { Msg } from "gt-react";
import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

export interface BotChannelPluginEditorProps {
  readonly formId: string;
  readonly botId: BotId;
  readonly channel: BotChannel | null;
  readonly saving: boolean;
  readonly onCanSubmitChange: (canSubmit: boolean) => void;
  readonly onSubmit: (input: BotUpsertChannelInput) => Promise<void>;
}

export interface BotChannelPlugin {
  readonly kind: BotChannelKind;
  readonly label: Msg | string;
  readonly description: Msg | string;
  readonly icon: LucideIcon;
  readonly summarizeConfig: (channel: BotChannel) => string | null;
  readonly Editor: ComponentType<BotChannelPluginEditorProps>;
}
