import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { botScopedKey } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { BotIcon, CornerLeftUpIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import { useEnvironments } from "../../state/environments";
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
  const { environments } = useEnvironments();
  const envLabelById = new Map(environments.map((env) => [env.environmentId, env.label] as const));

  const collaboration =
    aggregated.collaborationsByThreadKey.get(botScopedKey(environmentId, threadId)) ?? null;

  if (collaboration !== null) {
    const callerEnvId = collaboration.callerEnvironmentId;
    const isCrossMachine = callerEnvId !== null && callerEnvId !== environmentId;
    const callerMachineLabel =
      collaboration.callerEnvironmentLabel ??
      (callerEnvId !== null ? (envLabelById.get(callerEnvId) ?? null) : null);
    const callerName = collaboration.callerName ?? gt`Caller`;
    const displayName =
      isCrossMachine && callerMachineLabel ? `${callerName} (${callerMachineLabel})` : callerName;
    const canNavigateToCaller =
      callerEnvId !== null && environments.some((env) => env.environmentId === callerEnvId);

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
                aria-label={gt`Open parent bot: ${{ name: displayName }}`}
                disabled={!canNavigateToCaller}
                onClick={() => {
                  if (!canNavigateToCaller || callerEnvId === null) return;
                  useSidebarWorkspaceModeStore
                    .getState()
                    .setMode(collaboration.callerBotId !== null ? "bot" : "code");
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      scopeThreadRef(callerEnvId, collaboration.callerThreadId),
                    ),
                  });
                }}
              />
            }
          >
            {collaboration.callerBotAvatar ? (
              <span className="inline-flex size-4 shrink-0 items-center justify-center overflow-visible [&_svg]:size-full">
                <BotAvatar
                  avatar={collaboration.callerBotAvatar}
                  className="shrink-0"
                  size={16}
                  state={
                    collaboration.awaitingInput
                      ? "alert"
                      : collaboration.status === "running"
                        ? "working"
                        : collaboration.status === "failed"
                          ? "error"
                          : "idle"
                  }
                />
              </span>
            ) : (
              <BotIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            )}
            <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
              <T>
                From <Var>{displayName}</Var>
              </T>
            </span>
            {canNavigateToCaller ? (
              <CornerLeftUpIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            ) : null}
          </TooltipTrigger>
          <ThreadHoverCardPopup>
            <span className="block font-medium">{displayName}</span>
            <span className="block text-muted-foreground">
              {canNavigateToCaller ? (
                <T>Bot collaboration request · Click to return to caller</T>
              ) : (
                <T>Bot collaboration request from a linked environment</T>
              )}
            </span>
          </ThreadHoverCardPopup>
        </Tooltip>
      </ThreadDetailsSection>
    );
  }

  const codingMatch = (() => {
    for (const bot of aggregated.bots) {
      const task = bot.codingTasks.find(
        (entry) =>
          entry.childThreadId === threadId &&
          (entry.targetEnvironmentId ?? bot.environmentId) === environmentId,
      );
      if (task) return { bot, task };
    }
    return null;
  })();

  if (!codingMatch) return null;

  const { bot, task } = codingMatch;
  const isCrossMachine = bot.environmentId !== environmentId;
  const parentMachineLabel = envLabelById.get(bot.environmentId);
  const displayName =
    isCrossMachine && parentMachineLabel
      ? `${bot.profile.name} (${parentMachineLabel})`
      : bot.profile.name;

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
              aria-label={gt`Open parent bot: ${{ name: displayName }}`}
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
          <span className="inline-flex size-4 shrink-0 items-center justify-center overflow-visible [&_svg]:size-full">
            <BotAvatar
              avatar={bot.profile.avatar}
              className="shrink-0"
              size={16}
              state={
                task.awaitingInput
                  ? "alert"
                  : task.status === "running"
                    ? "working"
                    : task.status === "failed"
                      ? "error"
                      : "idle"
              }
            />
          </span>
          <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
            {displayName}
          </span>
          <CornerLeftUpIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        </TooltipTrigger>
        <ThreadHoverCardPopup>
          <span className="block font-medium">{displayName}</span>
          <span className="block text-muted-foreground">
            <T>Dispatched by this bot · Click to open parent bot</T>
          </span>
        </ThreadHoverCardPopup>
      </Tooltip>
    </ThreadDetailsSection>
  );
}
