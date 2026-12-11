import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { BotAvatar as BotAvatarConfig, BotId, EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";

import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ContextChip } from "../ContextChip";
import { ContextChipPopover } from "../contextChipParts";
import { Button } from "../ui/button";
import { PopoverClose } from "../ui/popover";
import { BotAvatar } from "./BotAvatar";

export interface InlineBotMentionTarget {
  readonly id: BotId;
  readonly name: string;
  readonly avatar: BotAvatarConfig;
  readonly model: string;
  readonly description: string | null;
}

export interface InlineBotMentionMatch {
  readonly start: number;
  readonly end: number;
  readonly bot: InlineBotMentionTarget;
  readonly source: string;
}

const EMPTY_BOT_MENTION_TARGETS: ReadonlyArray<InlineBotMentionTarget> = [];

function avatarKey(avatar: BotAvatarConfig): string {
  switch (avatar.kind) {
    case "living":
      return `l:${avatar.shape}:${avatar.palette}:${avatar.seed}`;
    case "winkfold":
      return `w:${avatar.variant}:${avatar.seed}:${avatar.avatarId ?? ""}:${avatar.shape}:${avatar.palette ?? ""}`;
    case "bloub":
      return `b:${avatar.shape}:${avatar.color}:${avatar.expression}`;
    case "asset":
      return `a:${avatar.assetPath}`;
  }
}

function targetsEqual(
  left: ReadonlyArray<InlineBotMentionTarget>,
  right: ReadonlyArray<InlineBotMentionTarget>,
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.model !== b.model ||
      a.description !== b.description ||
      avatarKey(a.avatar) !== avatarKey(b.avatar)
    ) {
      return false;
    }
  }
  return true;
}

// Memoized per environment so unrelated bot snapshot updates never rerender ChatMarkdown rows.
export const botMentionTargetsAtom = Atom.family((environmentId: string) =>
  Atom.make((get): ReadonlyArray<InlineBotMentionTarget> => {
    if (!environmentId) return EMPTY_BOT_MENTION_TARGETS;
    const aggregated = get(botClients.aggregated);
    const next: InlineBotMentionTarget[] = aggregated.bots
      .filter((entry) => entry.environmentId === environmentId && entry.profile.enabled)
      .map((entry) => ({
        id: entry.profile.id,
        name: entry.profile.name.trim(),
        avatar: entry.profile.avatar,
        model: entry.profile.defaultModelSelection.model,
        description:
          entry.profile.systemPromptPrefix?.trim().split(/\r?\n/u)[0]?.slice(0, 120) || null,
      }))
      .filter((entry) => entry.name.length > 0)
      .toSorted((a, b) => b.name.length - a.name.length);
    if (next.length === 0) return EMPTY_BOT_MENTION_TARGETS;
    const previous = Option.getOrNull(get.self<ReadonlyArray<InlineBotMentionTarget>>());
    return previous && targetsEqual(previous, next) ? previous : next;
  }).pipe(Atom.withLabel("bot-mention-targets")),
);

export function collectInlineBotMentions(
  text: string,
  bots: ReadonlyArray<InlineBotMentionTarget>,
): ReadonlyArray<InlineBotMentionMatch> {
  if (bots.length === 0 || !text.includes("@")) return [];
  const lower = text.toLowerCase();
  const matches: InlineBotMentionMatch[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const atIndex = text.indexOf("@", cursor);
    if (atIndex === -1) break;
    const prevChar = atIndex > 0 ? text[atIndex - 1] : "";
    if (prevChar && /[A-Za-z0-9._+-]/.test(prevChar)) {
      cursor = atIndex + 1;
      continue;
    }
    const quoted = text[atIndex + 1] === '"';
    const nameStart = atIndex + (quoted ? 2 : 1);
    let matched: InlineBotMentionMatch | null = null;
    for (const bot of bots) {
      const botLower = bot.name.toLowerCase();
      if (!lower.startsWith(botLower, nameStart)) continue;
      let end = nameStart + bot.name.length;
      if (quoted) {
        if (text[end] !== '"') continue;
        end += 1;
      } else {
        const nextChar = text[end] ?? "";
        if (nextChar && /[A-Za-z0-9_-]/.test(nextChar)) continue;
        if (nextChar === "." && /[A-Za-z0-9]/.test(text[end + 1] ?? "")) continue;
      }
      matched = {
        start: atIndex,
        end,
        bot,
        source: text.slice(atIndex, end),
      };
      break;
    }
    if (matched) {
      matches.push(matched);
      cursor = matched.end;
    } else {
      cursor = atIndex + 1;
    }
  }
  return matches;
}

export function hasInlineBotMention(
  text: string,
  bots: ReadonlyArray<InlineBotMentionTarget>,
): boolean {
  return collectInlineBotMentions(text, bots).length > 0;
}

export function useBotForMentionPath(
  environmentId: EnvironmentId | null | undefined,
  path: string,
) {
  const aggregated = useAtomValue(botClients.aggregated);
  if (!environmentId || !path) return null;
  const normalized = path.trim().toLowerCase();
  if (!normalized) return null;
  return (
    aggregated.bots.find(
      (entry) =>
        entry.environmentId === environmentId &&
        entry.profile.enabled &&
        entry.profile.name.trim().toLowerCase() === normalized,
    ) ?? null
  );
}

export function BotComposerMentionChip({
  environmentId,
  path,
}: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly path: string;
}) {
  const matched = useBotForMentionPath(environmentId, path);
  if (!matched) return null;
  return (
    <ContextChip
      contentEditable={false}
      data-composer-bot-mention-chip="true"
      dir="ltr"
      kind="mention"
      spellCheck={false}
    >
      <BotAvatar
        avatar={matched.profile.avatar}
        className="shrink-0"
        interactive={false}
        motion="off"
        size={14}
      />
      <span className="truncate font-medium">@{matched.profile.name}</span>
    </ContextChip>
  );
}

function BotMentionPopoverBody({
  bot,
  environmentId,
}: {
  readonly bot: InlineBotMentionTarget;
  readonly environmentId: EnvironmentId | null;
}) {
  const navigate = useNavigate();
  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const setMode = useSidebarWorkspaceModeStore((s) => s.setMode);

  const handleOpenBot = () => {
    if (!environmentId) return;
    setMode("bot");
    void openMainThread({ environmentId, input: { botId: bot.id } }).then((res) => {
      if (res._tag !== "Success") return;
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, res.value.threadId)),
      });
    });
  };

  return (
    <div className="space-y-3 p-2 text-sm">
      <div className="flex items-center gap-2.5">
        <BotAvatar avatar={bot.avatar} className="shrink-0" interactive={false} size={28} />
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{bot.name}</p>
          <p className="truncate text-xs text-muted-foreground">{bot.model}</p>
        </div>
      </div>
      {bot.description ? <p className="text-xs text-muted-foreground">{bot.description}</p> : null}
      {environmentId ? (
        <PopoverClose render={<Button onClick={handleOpenBot} size="sm" variant="outline" />}>
          <T>Open bot</T>
        </PopoverClose>
      ) : null}
    </div>
  );
}

export function BotInlineMentionChip({
  bot,
  environmentId,
  source,
}: {
  readonly bot: InlineBotMentionTarget;
  readonly environmentId: EnvironmentId | null;
  readonly source: string;
}) {
  const gt = useGT();
  return (
    <ContextChipPopover
      accessibleLabel={gt`Bot ${{ label: bot.name }}`}
      copyMarkdown={source}
      icon={
        <BotAvatar
          avatar={bot.avatar}
          className="shrink-0"
          interactive={false}
          motion="off"
          size={14}
        />
      }
      kind="mention"
      label={`@${bot.name}`}
    >
      <BotMentionPopoverBody bot={bot} environmentId={environmentId} />
    </ContextChipPopover>
  );
}
