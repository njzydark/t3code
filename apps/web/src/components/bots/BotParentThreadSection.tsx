import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CornerLeftUpIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { BotAvatar } from "./BotAvatar";

export function BotParentThreadSection({
  environmentId,
  threadId,
  separated,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly separated?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const aggregated = useAtomValue(botClients.aggregated);

  const match = (() => {
    for (const bot of aggregated.bots) {
      const task = bot.dispatchedThreads.find(
        (entry) =>
          entry.childThreadId === threadId &&
          (entry.targetEnvironmentId ?? bot.environmentId) === environmentId,
      );
      if (task) return { bot, task };
    }
    return null;
  })();

  if (!match) return null;

  const { bot, task } = match;
  const isCollaboration = task.kind === "bot_collaboration";
  return (
    <ThreadDetailsSection
      headingId="thread-details-parent-bot-heading"
      {...(separated !== undefined ? { separated } : {})}
      showHeading={false}
      title={gt`Parent bot`}
    >
      <Tooltip>
        <TooltipTrigger
          delay={250}
          render={
            <ThreadDetailsControl
              aria-label={gt`Open parent bot: ${{ name: bot.profile.name }}`}
              onClick={() => {
                useSidebarWorkspaceModeStore.getState().setMode("bot");
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(
                    scopeThreadRef(bot.environmentId, task.rootThreadId),
                  ),
                });
              }}
            />
          }
        >
          <BotAvatar
            avatar={bot.profile.avatar}
            className="shrink-0"
            size={16}
            state={task.status === "running" ? "thinking" : "idle"}
          />
          <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
            {isCollaboration ? (
              <T>
                From <Var>{bot.profile.name}</Var>
              </T>
            ) : (
              bot.profile.name
            )}
          </span>
          <CornerLeftUpIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        </TooltipTrigger>
        <ThreadHoverCardPopup>
          <span className="block font-medium">{bot.profile.name}</span>
          <span className="block text-muted-foreground">
            {isCollaboration ? (
              <T>Bot collaboration request · Click to return to caller</T>
            ) : (
              <T>Dispatched by this bot · Click to open parent bot</T>
            )}
          </span>
        </ThreadHoverCardPopup>
      </Tooltip>
    </ThreadDetailsSection>
  );
}
