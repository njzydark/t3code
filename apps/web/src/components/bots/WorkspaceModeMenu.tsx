import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react";
import { BotIcon, CheckIcon, ChevronDownIcon, Code2Icon, SettingsIcon } from "lucide-react";
import type { ReactNode } from "react";

import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuShortcut, MenuTrigger } from "../ui/menu";

export function WorkspaceModeMenu({
  onBackdrop,
  renderBrandMark,
}: {
  onBackdrop: boolean;
  renderBrandMark: (mode: "code" | "bot") => ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const mode = useSidebarWorkspaceModeStore((s) => s.mode);
  const setMode = useSidebarWorkspaceModeStore((s) => s.setMode);
  const botState = useAtomValue(botClients.aggregated);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const toggleShortcutLabel = shortcutLabelForCommand(keybindings, "workspace.toggleBotMode");
  const attentionCount = botState.attentionCount;
  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });

  async function handleEnterBotMode() {
    setMode("bot");
    const firstBot = botState.bots[0];
    if (!firstBot) {
      void navigate({ to: "/" });
      return;
    }
    const res = await openMainThread({
      environmentId: firstBot.environmentId,
      input: { botId: firstBot.profile.id },
    });
    if (res._tag === "Success") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(firstBot.environmentId, res.value.threadId)),
      });
    }
  }

  return (
    <Menu>
      <MenuTrigger
        aria-label={
          mode === "bot" ? gt`Switch workspace mode (T3 Bot)` : gt`Switch workspace mode (T3 Code)`
        }
        render={
          <button
            className={cn(
              "relative z-10 ml-[var(--workspace-titlebar-content-left)] flex h-7 w-fit min-w-0 shrink-0 cursor-pointer items-center gap-1 overflow-hidden rounded-md px-1 outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset [-webkit-app-region:no-drag]",
              onBackdrop ? "text-white hover:bg-white/10" : "text-foreground",
            )}
            type="button"
          />
        }
      >
        {renderBrandMark(mode)}
        {attentionCount > 0 && mode === "code" ? (
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
        ) : null}
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 opacity-60",
            onBackdrop ? "text-white/80" : "text-muted-foreground",
          )}
        />
      </MenuTrigger>
      <MenuPopup align="start" side="bottom" sideOffset={6}>
        <MenuItem
          onClick={() => {
            setMode("code");
            void navigate({ to: "/" });
          }}
        >
          <Code2Icon className="size-3.5" />
          <span className="flex-1">{"T3 Code"}</span>
          {mode === "code" ? (
            <CheckIcon className="size-3.5 text-muted-foreground" />
          ) : toggleShortcutLabel ? (
            <MenuShortcut>{toggleShortcutLabel}</MenuShortcut>
          ) : null}
        </MenuItem>
        <MenuItem onClick={() => void handleEnterBotMode()}>
          <BotIcon className="size-3.5" />
          <span className="flex-1">
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product wordmark */}
            {"T3 Bot"}
          </span>
          {attentionCount > 0 ? (
            <Badge size="sm" variant="warning">
              {attentionCount}
            </Badge>
          ) : null}
          {mode === "bot" ? (
            <CheckIcon className="size-3.5 text-muted-foreground" />
          ) : toggleShortcutLabel ? (
            <MenuShortcut>{toggleShortcutLabel}</MenuShortcut>
          ) : null}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => void navigate({ to: "/settings/bots" })}>
          <SettingsIcon className="size-3.5" />
          <span>
            <T>Bots & channels settings</T>
          </span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
