import { useAtomValue } from "@effect/atom-react";
import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type BotProfile, type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  MessageCircleQuestionIcon,
  PencilIcon,
  PlusIcon,
  RadioIcon,
  SearchIcon,
  SettingsIcon,
  ShieldAlertIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { botClients } from "../../state/bots";
import { useVisibleThreadShells } from "../../state/entities";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarGroup, SidebarInput, useSidebarMobile } from "../ui/sidebar";
import { BotAvatar, BotAvatarGroup } from "./BotAvatar";
import { BotEditorDialog } from "./BotProfileDialog";
import { BotRoomDialog } from "./BotRoomDialog";

export function BotSidebarHeader({
  searchQuery,
  onSearchQueryChange,
}: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const state = useAtomValue(botClients.aggregated);
  const primaryEnvId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const connectedEnvs = environments.filter((env) => env.connection.phase === "connected");
  const targetEnvId: EnvironmentId | null =
    primaryEnvId ?? state.bots[0]?.environmentId ?? connectedEnvs[0]?.environmentId ?? null;

  const [newBotOpen, setNewBotOpen] = useState(false);
  const [newRoomOpen, setNewRoomOpen] = useState(false);

  const roomTargetEnvId: EnvironmentId | null = (() => {
    const counts = new Map<EnvironmentId, number>();
    for (const entry of state.bots) {
      counts.set(entry.environmentId, (counts.get(entry.environmentId) ?? 0) + 1);
    }
    if (targetEnvId && (counts.get(targetEnvId) ?? 0) >= 2) return targetEnvId;
    for (const [envId, count] of counts.entries()) {
      if (count >= 2) return envId;
    }
    return null;
  })();
  const envProfiles = roomTargetEnvId
    ? state.bots.filter((entry) => entry.environmentId === roomTargetEnvId).map((e) => e.profile)
    : [];
  const canCreateGroup = roomTargetEnvId !== null;

  return (
    <>
      <SidebarGroup className="z-[1]">
        <div className="flex items-center gap-1">
          <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
            <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
            <SidebarInput
              aria-label={gt`Search bots`}
              className="min-w-0 flex-1"
              nativeInput
              onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
              placeholder={gt`Search bots`}
              type="search"
              value={searchQuery}
            />
            {searchQuery.length > 0 ? (
              <Button
                aria-label={gt`Clear search`}
                onClick={() => onSearchQueryChange("")}
                size="icon-micro"
                variant="ghost-muted"
              >
                <XIcon className="size-3.5" />
              </Button>
            ) : null}
          </div>

          {canCreateGroup ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    aria-label={gt`Create bot or group`}
                    size="icon-sm"
                    variant="ghost-muted"
                  />
                }
              >
                <PlusIcon className="size-4 text-(--sidebar-icon-color)" />
              </MenuTrigger>
              <MenuPopup align="end" side="bottom" sideOffset={6}>
                <MenuItem
                  onClick={() => {
                    if (isMobile) setOpenMobile(false);
                    if (targetEnvId) setNewBotOpen(true);
                    else void navigate({ to: "/settings/bots" });
                  }}
                >
                  <BotIcon className="size-3.5" />
                  <span>
                    <T>New bot</T>
                  </span>
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    if (isMobile) setOpenMobile(false);
                    setNewRoomOpen(true);
                  }}
                >
                  <UsersIcon className="size-3.5" />
                  <span>
                    <T>New group</T>
                  </span>
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  onClick={() => {
                    if (isMobile) setOpenMobile(false);
                    void navigate({ to: "/settings/bots" });
                  }}
                >
                  <SettingsIcon className="size-3.5" />
                  <span>
                    <T>Bots & channels settings</T>
                  </span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : (
            <SidebarHeaderIconButton
              label={gt`New bot`}
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                if (targetEnvId) setNewBotOpen(true);
                else void navigate({ to: "/settings/bots" });
              }}
            >
              <PlusIcon className="size-4 text-(--sidebar-icon-color)" />
            </SidebarHeaderIconButton>
          )}
        </div>
      </SidebarGroup>

      <Dialog onOpenChange={setNewBotOpen} open={newBotOpen}>
        <DialogPopup className="max-w-lg">
          {newBotOpen && targetEnvId ? (
            <BotEditorDialog
              environmentId={targetEnvId}
              environments={environments}
              onClose={() => setNewBotOpen(false)}
              profile={null}
            />
          ) : null}
        </DialogPopup>
      </Dialog>

      <Dialog onOpenChange={setNewRoomOpen} open={newRoomOpen}>
        <DialogPopup className="max-w-lg">
          {newRoomOpen && roomTargetEnvId ? (
            <BotRoomDialog
              environmentId={roomTargetEnvId}
              onClose={() => setNewRoomOpen(false)}
              onSaved={(savedRoom) => {
                void navigate({
                  to: "/bots/rooms/$environmentId/$roomId",
                  params: { environmentId: roomTargetEnvId, roomId: savedRoom.id },
                });
              }}
              profiles={envProfiles}
              room={null}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function BotSidebarList({ searchQuery = "" }: { readonly searchQuery?: string }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const decodedPathname = (() => {
    try {
      const once = decodeURIComponent(pathname);
      try {
        return decodeURIComponent(once);
      } catch {
        return once;
      }
    } catch {
      return pathname;
    }
  })();

  const state = useAtomValue(botClients.aggregated);
  const visibleShells = useVisibleThreadShells();
  const providersByEnv = useEnvironmentProviders();
  const { environments } = useEnvironments();
  const envLabelById = new Map(environments.map((env) => [env.environmentId, env.label] as const));
  const showHostLabel = new Set(state.bots.map((entry) => entry.environmentId)).size > 1;
  const openMainThread = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const resolvePairing = useAtomCommand(botClients.resolvePairing, { reportFailure: false });
  const resolveEscalation = useAtomCommand(botClients.resolveEscalation, { reportFailure: false });
  const [editingBot, setEditingBot] = useState<{
    readonly environmentId: EnvironmentId;
    readonly profile: BotProfile;
  } | null>(null);

  const shellByKey = new Map(
    visibleShells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell] as const),
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredBots =
    normalizedQuery.length === 0
      ? state.bots
      : state.bots.filter(
          (item) =>
            item.profile.name.toLowerCase().includes(normalizedQuery) ||
            item.profile.defaultModelSelection.model.toLowerCase().includes(normalizedQuery),
        );
  const filteredRooms =
    normalizedQuery.length === 0
      ? state.rooms
      : state.rooms.filter(
          (entry) =>
            entry.room.name.toLowerCase().includes(normalizedQuery) ||
            entry.members.some((m) => m.name.toLowerCase().includes(normalizedQuery)),
        );

  async function handleOpenBot(
    environmentId: (typeof state.bots)[number]["environmentId"],
    botId: (typeof state.bots)[number]["profile"]["id"],
  ) {
    const res = await openMainThread({ environmentId, input: { botId } });
    if (res._tag === "Success") {
      if (isMobile) setOpenMobile(false);
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, res.value.threadId)),
      });
    }
  }

  return (
    <div className="flex flex-col gap-2 px-2 py-1">
      {state.pendingPairings.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-warning/30 bg-warning/8 p-2">
          <span className="text-2xs font-medium text-warning-foreground">
            <T>Pending pairing requests</T>
          </span>
          {state.pendingPairings.map(({ environmentId, pairing, channelName }) => (
            <div className="flex items-center justify-between gap-2 text-xs" key={pairing.id}>
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {pairing.displayName ?? pairing.externalId}
                </div>
                <div className="truncate text-2xs text-muted-foreground">
                  <T>
                    Code <Var>{pairing.code}</Var> · <Var>{channelName}</Var>
                  </T>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  aria-label={gt`Approve pairing`}
                  onClick={() =>
                    void resolvePairing({
                      environmentId,
                      input: { id: pairing.id, decision: "approve" },
                    })
                  }
                  size="icon-xs"
                  variant="outline"
                >
                  <CheckIcon className="size-3" />
                </Button>
                <Button
                  aria-label={gt`Reject pairing`}
                  onClick={() =>
                    void resolvePairing({
                      environmentId,
                      input: { id: pairing.id, decision: "reject" },
                    })
                  }
                  size="icon-xs"
                  variant="ghost"
                >
                  <XIcon className="size-3" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {state.pendingEscalations.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-info/30 bg-info/8 p-2">
          <span className="text-2xs font-medium text-info-foreground">
            <T>Pending task authorizations</T>
          </span>
          {state.pendingEscalations.map(({ environmentId, escalation, botName }) => (
            <div className="flex flex-col gap-1 text-xs" key={escalation.id}>
              <div className="truncate font-medium">{botName}</div>
              <div className="line-clamp-2 text-2xs text-muted-foreground">
                {escalation.summary}
              </div>
              <div className="flex items-center gap-1 pt-0.5">
                <Button
                  onClick={() =>
                    void resolveEscalation({
                      environmentId,
                      input: { id: escalation.id, decision: "approve" },
                    })
                  }
                  size="xs"
                  variant="default"
                >
                  <T>Approve</T>
                </Button>
                <Button
                  onClick={() =>
                    void resolveEscalation({
                      environmentId,
                      input: { id: escalation.id, decision: "reject" },
                    })
                  }
                  size="xs"
                  variant="ghost"
                >
                  <T>Reject</T>
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {state.bots.length === 0 && state.rooms.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border p-4 text-center">
          <p className="text-xs text-muted-foreground">
            <T>No bots configured on connected environments yet.</T>
          </p>
          <Button
            onClick={() => void navigate({ to: "/settings/bots" })}
            size="xs"
            variant="outline"
          >
            <SettingsIcon className="size-3.5" />
            <T>Set up your first bot</T>
          </Button>
        </div>
      ) : filteredBots.length === 0 && filteredRooms.length === 0 ? (
        <p className="px-2 py-4 text-center text-xs text-muted-foreground">
          <T>No matching bots</T>
        </p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {filteredRooms.length > 0 && filteredBots.length > 0 ? (
            <div className="flex items-center justify-between px-2 pt-1 pb-0.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground/75">
              <span>
                <T>Groups</T>
              </span>
              <span className="tabular-nums">{filteredRooms.length}</span>
            </div>
          ) : null}
          {filteredRooms.map(({ environmentId, room, members }) => {
            const isRoomSelected = decodedPathname.includes(room.id);
            const roomShells = members.flatMap((member) => {
              const shell = shellByKey.get(
                `${environmentId}:${ThreadId.make(`bot-room:${room.id}:${member.id}`)}`,
              );
              return shell ? [shell] : [];
            });
            const roomApprovalCount = roomShells.filter(
              (shell) => shell.hasPendingApprovals || shell.hasPendingUserInput,
            ).length;
            const isRoomWorking = roomShells.some((shell) => {
              const status = shell.latestRun?.status;
              return status === "queued" || status === "running";
            });
            const roomMembersWithState = members.map((member) => {
              const shell = shellByKey.get(
                `${environmentId}:${ThreadId.make(`bot-room:${room.id}:${member.id}`)}`,
              );
              const status = shell?.latestRun?.status;
              const state: BotAvatarVisualState = !member.enabled
                ? "sleep"
                : shell?.hasPendingApprovals || shell?.hasPendingUserInput
                  ? "alert"
                  : status === "queued" ||
                      status === "preparing" ||
                      status === "starting" ||
                      status === "running" ||
                      status === "waiting"
                    ? "thinking"
                    : status === "failed"
                      ? "error"
                      : "idle";
              return { name: member.name, avatar: member.avatar, state };
            });
            return (
              <button
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-sidebar-row-hover",
                  isRoomSelected && "bg-sidebar-row-selected",
                )}
                key={`room:${environmentId}:${room.id}`}
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                  void navigate({
                    to: "/bots/rooms/$environmentId/$roomId",
                    params: { environmentId, roomId: room.id },
                  });
                }}
                type="button"
              >
                <div className="flex min-w-[30px] shrink-0 items-center">
                  <BotAvatarGroup
                    max={3}
                    members={roomMembersWithState}
                    motion={isRoomWorking || roomApprovalCount > 0 ? "always" : "off"}
                    overlap={8}
                    ringColor="var(--sidebar)"
                    ringWidth={2}
                    size={22}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{room.name}</span>
                    <span className="shrink-0 text-2xs tabular-nums text-muted-foreground/70">
                      {members.length}
                    </span>
                    {roomApprovalCount > 0 ? (
                      <Badge className="ms-auto" size="sm" variant="warning">
                        {roomApprovalCount}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="truncate text-2xs text-muted-foreground">
                    {roomApprovalCount > 0 ? (
                      <span className="font-medium text-warning-foreground">
                        <T>Needs approval</T>
                      </span>
                    ) : isRoomWorking ? (
                      <span className="text-info">
                        <T>Working…</T>
                      </span>
                    ) : (
                      members.map((m) => m.name).join(" · ")
                    )}
                  </div>
                </div>
              </button>
            );
          })}

          {filteredRooms.length > 0 && filteredBots.length > 0 ? (
            <div className="flex items-center justify-between px-2 pt-2.5 pb-0.5 text-2xs font-medium uppercase tracking-wide text-muted-foreground/75">
              <span>
                <T>Bots</T>
              </span>
              <span className="tabular-nums">{filteredBots.length}</span>
            </div>
          ) : null}

          {filteredBots.map((item) => {
            const bindingThreadIds = new Set(item.bindings.map((binding) => binding.threadId));
            const botThreads = visibleShells.filter(
              (shell) =>
                shell.environmentId === item.environmentId &&
                !String(shell.id).startsWith("bot-room:") &&
                (shell.projectId === item.profile.workspaceProjectId ||
                  bindingThreadIds.has(shell.id)),
            );
            const dispatchedShells = [
              ...item.codingTasks.flatMap((task) => {
                const targetEnv = task.targetEnvironmentId ?? item.environmentId;
                const shell = shellByKey.get(`${targetEnv}:${task.childThreadId}`);
                return shell ? [shell] : [];
              }),
              ...item.collaborations.flatMap((collab) => {
                const shell = shellByKey.get(
                  `${collab.targetEnvironmentId}:${collab.childThreadId}`,
                );
                return shell ? [shell] : [];
              }),
            ];
            const relatedShells = [...botThreads, ...dispatchedShells];
            const relatedShellByKey = new Map(
              relatedShells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell] as const),
            );
            const dedupedRelatedShells = [...relatedShellByKey.values()];
            const approvalShellCount = dedupedRelatedShells.filter(
              (shell) => shell.hasPendingApprovals,
            ).length;
            const userInputShellCount = dedupedRelatedShells.filter(
              (shell) => !shell.hasPendingApprovals && shell.hasPendingUserInput,
            ).length;
            const remoteCollabAwaitingCount = item.collaborations.filter((collab) => {
              if (!collab.awaitingInput) return false;
              const shell = relatedShellByKey.get(
                `${collab.targetEnvironmentId}:${collab.childThreadId}`,
              );
              return !(shell?.hasPendingApprovals || shell?.hasPendingUserInput);
            }).length;
            const pendingGovernanceCount =
              item.pendingPairings.length + item.pendingEscalations.length;
            const totalAlertCount =
              approvalShellCount +
              userInputShellCount +
              remoteCollabAwaitingCount +
              pendingGovernanceCount;

            const isBotThreadWorking = botThreads.some((shell) => {
              const runStatus = shell.latestRun?.status;
              return (
                runStatus === "queued" ||
                runStatus === "preparing" ||
                runStatus === "starting" ||
                runStatus === "running" ||
                runStatus === "waiting"
              );
            });
            const connectedChannels = item.channels.filter(
              (c) => c.status?.state === "connected",
            ).length;
            const isActiveRunStatus = (
              status: string | undefined,
              fallbackRunning: boolean,
            ): boolean => {
              if (!fallbackRunning) return false;
              return (
                status !== "completed" &&
                status !== "failed" &&
                status !== "cancelled" &&
                status !== "interrupted"
              );
            };
            const runningCodingCount = item.codingTasks.filter((t) => {
              const targetEnv = t.targetEnvironmentId ?? item.environmentId;
              const runStatus = shellByKey.get(`${targetEnv}:${t.childThreadId}`)?.latestRun
                ?.status;
              return isActiveRunStatus(runStatus, t.status === "running");
            }).length;
            const runningCollabCount = item.collaborations.filter((collab) => {
              const runStatus = shellByKey.get(
                `${collab.targetEnvironmentId}:${collab.childThreadId}`,
              )?.latestRun?.status;
              return isActiveRunStatus(runStatus, collab.status === "running");
            }).length;
            const runningTasks = runningCodingCount + runningCollabCount;
            const isSelected =
              item.profile.workspaceProjectId !== null &&
              decodedPathname.includes(item.profile.workspaceProjectId);

            const avatarState: BotAvatarVisualState = !item.profile.enabled
              ? "sleep"
              : totalAlertCount > 0
                ? "alert"
                : isBotThreadWorking
                  ? "thinking"
                  : runningTasks > 0
                    ? "working"
                    : "idle";

            const envProviders = providersByEnv.get(item.environmentId) ?? [];
            const selection = item.profile.defaultModelSelection;
            const provider = envProviders.find(
              (entry) => entry.instanceId === selection.instanceId,
            );
            const modelEntry = provider?.models.find((entry) => entry.slug === selection.model);
            const modelDisplayName = getDisplayModelName(
              modelEntry
                ? { slug: modelEntry.slug, name: modelEntry.name }
                : { slug: selection.model, name: selection.model },
            );
            const hostLabel = showHostLabel ? envLabelById.get(item.environmentId) : undefined;

            return (
              <div
                className={cn(
                  "group relative flex items-center rounded-lg transition-colors hover:bg-sidebar-row-hover",
                  isSelected && "bg-sidebar-row-selected",
                )}
                key={`${item.environmentId}:${item.profile.id}`}
              >
                <button
                  className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-2 text-left"
                  onClick={() => void handleOpenBot(item.environmentId, item.profile.id)}
                  type="button"
                >
                  <BotAvatar
                    avatar={item.profile.avatar}
                    className="shrink-0"
                    size={30}
                    state={avatarState}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{item.profile.name}</span>
                      {totalAlertCount > 0 ? (
                        <Badge className="ms-auto" size="sm" variant="warning">
                          {totalAlertCount}
                        </Badge>
                      ) : runningTasks > 0 ? (
                        <Badge className="ms-auto" size="sm" variant="info">
                          {runningTasks}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                      {approvalShellCount > 0 ||
                      remoteCollabAwaitingCount > 0 ||
                      pendingGovernanceCount > 0 ? (
                        <>
                          <ShieldAlertIcon className="size-3 shrink-0 text-warning" />
                          <span className="truncate font-medium text-warning-foreground">
                            <T>Needs approval</T>
                          </span>
                        </>
                      ) : userInputShellCount > 0 ? (
                        <>
                          <MessageCircleQuestionIcon className="size-3 shrink-0 text-warning" />
                          <span className="truncate font-medium text-warning-foreground">
                            <T>Needs input</T>
                          </span>
                        </>
                      ) : isBotThreadWorking ? (
                        <span className="truncate text-info">
                          <T>Working…</T>
                        </span>
                      ) : runningTasks > 0 ? (
                        <span className="truncate text-info">
                          <T>
                            <Var>{runningTasks}</Var> running
                          </T>
                        </span>
                      ) : item.channels.length > 0 ? (
                        <>
                          <RadioIcon
                            className={cn(
                              "size-3 shrink-0",
                              connectedChannels > 0 ? "text-success" : "text-muted-foreground/60",
                            )}
                          />
                          <span className="truncate">
                            <T>
                              <Var>{connectedChannels}</Var>/<Var>{item.channels.length}</Var>{" "}
                              online
                            </T>
                          </span>
                        </>
                      ) : (
                        <span className="truncate">
                          {hostLabel ? `${hostLabel} · ${modelDisplayName}` : modelDisplayName}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
                <div className="shrink-0 pe-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  <Button
                    aria-label={gt`Edit ${{ name: item.profile.name }}`}
                    onClick={() =>
                      setEditingBot({
                        environmentId: item.environmentId,
                        profile: item.profile,
                      })
                    }
                    size="icon-xs"
                    variant="ghost"
                  >
                    <PencilIcon className="size-3 text-muted-foreground" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog
        onOpenChange={(open) => {
          if (!open) setEditingBot(null);
        }}
        open={editingBot !== null}
      >
        <DialogPopup className="max-w-lg">
          {editingBot !== null ? (
            <BotEditorDialog
              environmentId={editingBot.environmentId}
              environments={environments}
              onClose={() => setEditingBot(null)}
              profile={editingBot.profile}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </div>
  );
}

export function useBotSidebarSearchState() {
  const [searchQuery, setSearchQuery] = useState("");
  return { searchQuery, setSearchQuery };
}
