import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedBotCollaboration, ScopedBotProfile } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  BotIcon,
  CornerLeftUpIcon,
  HomeIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { BotAvatar } from "./BotAvatar";

const RECENT_COMPLETED_WINDOW_MS = 10 * 60_000;

export function BotCollaborationBanner({
  environmentId,
  threadId,
  activeCollaboration,
  matchedBotEntry,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly activeCollaboration: ScopedBotCollaboration | null;
  readonly matchedBotEntry: ScopedBotProfile | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const envLabelById = new Map(environments.map((env) => [env.environmentId, env.label] as const));

  const latestInboundCompleted =
    activeCollaboration === null && matchedBotEntry !== null
      ? (matchedBotEntry.collaborations.find((collab) => {
          if (collab.direction !== "inbound") return false;
          if (collab.childThreadId === threadId && collab.targetEnvironmentId === environmentId) {
            return false;
          }
          if (collab.status === "running" || collab.awaitingInput) return false;
          return !dismissedKeys.has(`${collab.childThreadId}:${collab.updatedAt}`);
        }) ?? null)
      : null;
  const completedUpdatedMs =
    latestInboundCompleted !== null ? Date.parse(latestInboundCompleted.updatedAt) : Number.NaN;
  const completedExpiryMs = Number.isFinite(completedUpdatedMs)
    ? completedUpdatedMs + RECENT_COMPLETED_WINDOW_MS
    : null;
  const completedExpired = useDeadlinePassed(completedExpiryMs);

  // Mode A: Inside a `bot-collab:*` thread -> show collaboration context header bar with quick jumps.
  if (activeCollaboration !== null) {
    const callerEnvId = activeCollaboration.callerEnvironmentId;
    const isCrossMachine = callerEnvId !== null && callerEnvId !== environmentId;
    const callerMachine =
      activeCollaboration.callerEnvironmentLabel ??
      (callerEnvId !== null ? (envLabelById.get(callerEnvId) ?? null) : null);
    const callerLabel = activeCollaboration.callerName ?? gt`Caller`;
    const callerDisplay =
      isCrossMachine && callerMachine ? `${callerLabel} (${callerMachine})` : callerLabel;
    const canJumpToCaller =
      callerEnvId !== null && environments.some((env) => env.environmentId === callerEnvId);
    const homeBinding =
      matchedBotEntry?.bindings.find((b) => b.chatKind === "direct") ??
      matchedBotEntry?.bindings[0] ??
      null;

    const handleReturnToBotHome = async () => {
      if (!matchedBotEntry) return;
      useSidebarWorkspaceModeStore.getState().setMode("bot");
      if (homeBinding !== null) {
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(matchedBotEntry.environmentId, homeBinding.threadId),
          ),
        });
        return;
      }
      const res = await openMainThread({
        environmentId: matchedBotEntry.environmentId,
        input: { botId: matchedBotEntry.profile.id },
      });
      if (res._tag === "Success") {
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(matchedBotEntry.environmentId, res.value.threadId),
          ),
        });
      }
    };

    return (
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-1.5 text-xs sm:px-5"
        data-bot-collaboration-bar=""
      >
        <div className="flex min-w-0 items-center gap-2">
          {activeCollaboration.callerBotAvatar ? (
            <BotAvatar
              avatar={activeCollaboration.callerBotAvatar}
              className="shrink-0"
              size={18}
              state={
                activeCollaboration.awaitingInput
                  ? "alert"
                  : activeCollaboration.status === "running"
                    ? "working"
                    : activeCollaboration.status === "failed"
                      ? "error"
                      : "idle"
              }
            />
          ) : activeCollaboration.awaitingInput ? (
            <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
          ) : activeCollaboration.status === "running" ? (
            <Spinner className="size-3.5 shrink-0" />
          ) : (
            <ArrowLeftRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 truncate text-foreground">
            <T>
              Bot collaboration from <Var>{callerDisplay}</Var>
            </T>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {canJumpToCaller && callerEnvId !== null ? (
            <Button
              onClick={() => {
                useSidebarWorkspaceModeStore
                  .getState()
                  .setMode(activeCollaboration.callerBotId !== null ? "bot" : "code");
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(
                    scopeThreadRef(callerEnvId, activeCollaboration.callerThreadId),
                  ),
                });
              }}
              size="xs"
              variant="ghost"
            >
              <CornerLeftUpIcon aria-hidden className="size-3" />
              <span className="max-w-32 truncate">{callerLabel}</span>
            </Button>
          ) : null}
          {matchedBotEntry !== null ? (
            <Button onClick={() => void handleReturnToBotHome()} size="xs" variant="ghost">
              <HomeIcon aria-hidden className="size-3" />
              <span className="max-w-32 truncate">
                <T>
                  <Var>{matchedBotEntry.profile.name}</Var> Home
                </T>
              </span>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  // Mode B: Inside a Bot's main/side conversation -> highlight active or recently completed inbound collaborations.
  if (matchedBotEntry === null) return null;

  const activeInbound = matchedBotEntry.collaborations.filter((collab) => {
    if (collab.direction !== "inbound") return false;
    if (collab.childThreadId === threadId && collab.targetEnvironmentId === environmentId) {
      return false;
    }
    return collab.status === "running" || collab.awaitingInput;
  });

  const highlighted = activeInbound[0] ?? (completedExpired ? null : latestInboundCompleted);
  if (!highlighted) return null;

  const isCrossMachine =
    highlighted.callerEnvironmentId !== null && highlighted.callerEnvironmentId !== environmentId;
  const callerMachine =
    highlighted.callerEnvironmentLabel ??
    (highlighted.callerEnvironmentId !== null
      ? (envLabelById.get(highlighted.callerEnvironmentId) ?? null)
      : null);
  const callerName = highlighted.callerName ?? gt`Caller`;
  const callerDisplay =
    isCrossMachine && callerMachine ? `${callerName} (${callerMachine})` : callerName;
  const isActive = highlighted.status === "running" || highlighted.awaitingInput;
  const extraCount = activeInbound.length > 0 ? activeInbound.length - 1 : 0;
  const dismissKey = `${highlighted.childThreadId}:${highlighted.updatedAt}`;

  return (
    <div
      className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-1.5 text-xs sm:px-5"
      data-bot-inbound-collaboration-strip=""
    >
      <div className="flex min-w-0 items-center gap-2">
        {highlighted.callerBotAvatar ? (
          <BotAvatar
            avatar={highlighted.callerBotAvatar}
            className="shrink-0"
            size={18}
            state={
              highlighted.awaitingInput
                ? "alert"
                : isActive
                  ? "working"
                  : highlighted.status === "failed"
                    ? "error"
                    : "done"
            }
          />
        ) : highlighted.awaitingInput ? (
          <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
        ) : isActive ? (
          <Spinner className="size-3.5 shrink-0" />
        ) : (
          <BotIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 truncate text-foreground">
          {highlighted.awaitingInput ? (
            <T>
              Collaboration from <Var>{callerDisplay}</Var> needs approval
            </T>
          ) : isActive ? (
            <T>
              Collaboration from <Var>{callerDisplay}</Var> in progress
            </T>
          ) : highlighted.status === "failed" ? (
            <T>
              Collaboration from <Var>{callerDisplay}</Var> failed
            </T>
          ) : (
            <T>
              Collaboration from <Var>{callerDisplay}</Var> completed
            </T>
          )}
          {extraCount > 0 ? (
            <span className="ml-1.5 text-muted-foreground">
              <T>
                (+<Var>{extraCount}</Var> more)
              </T>
            </span>
          ) : null}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          onClick={() => {
            useSidebarWorkspaceModeStore.getState().setMode("bot");
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(highlighted.targetEnvironmentId, highlighted.childThreadId),
              ),
            });
          }}
          size="xs"
          variant="ghost"
        >
          <T>View</T>
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </Button>
        {!isActive ? (
          <Button
            aria-label={gt`Dismiss collaboration notice`}
            onClick={() =>
              setDismissedKeys((prev) => {
                const next = new Set(prev);
                next.add(dismissKey);
                return next;
              })
            }
            size="icon-xs"
            variant="ghost"
          >
            <XIcon aria-hidden className="size-3 text-muted-foreground" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
