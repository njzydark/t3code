import type { BotChannelKind } from "@t3tools/contracts";

import { feishuChannelPlugin } from "./feishuPlugin";
import { telegramChannelPlugin } from "./telegramPlugin";
import type { BotChannelPlugin } from "./types";

/**
 * Registered channel adapter UI plugins.
 * Add new messaging platforms (e.g. Telegram, Slack, Discord, WeCom) by registering a plugin here.
 */
export const BOT_CHANNEL_PLUGINS: ReadonlyArray<BotChannelPlugin> = [
  feishuChannelPlugin,
  telegramChannelPlugin,
];

export function getChannelPlugin(
  kind: BotChannelKind | (string & {}),
): BotChannelPlugin | undefined {
  return BOT_CHANNEL_PLUGINS.find((plugin) => plugin.kind === kind);
}
