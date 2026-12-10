import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import type { BotAvatar as BotAvatarConfig, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlusIcon, SettingsIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { botClients } from "../../state/bots";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { BotAvatar, BotAvatarGroup } from "./BotAvatar";
import { BotEditorDialog } from "./BotProfileDialog";
import { BotRoomDialog } from "./BotRoomDialog";

const HERO_PLACEHOLDER_AVATAR: BotAvatarConfig = {
  kind: "winkfold",
  variant: "profiles",
  seed: "t3-bot-home",
  avatarId: null,
  shape: "squircle",
  palette: null,
};

export function BotHomeEmptyState() {
  const gt = useGT();
  const navigate = useNavigate();
  const contentArea = workspaceAreaProps("home", 1, gt`Bots`);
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
  const hasBots = state.bots.length > 0;
  const canCreateGroup = roomTargetEnvId !== null;
  const heroProfiles = state.bots.map((entry) => entry.profile);

  return (
    <SidebarInset
      {...contentArea}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      role="main"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty className="flex-1" size="hero">
          <div className="w-full max-w-lg px-8 py-12">
            <EmptyHeader className="max-w-none">
              <div className="mb-4 flex justify-center">
                {heroProfiles.length >= 2 ? (
                  <BotAvatarGroup
                    interactive
                    max={5}
                    members={heroProfiles}
                    motion="hover"
                    ringColor="var(--background)"
                    ringWidth={2}
                    size={42}
                  />
                ) : (
                  <BotAvatar
                    avatar={heroProfiles[0]?.avatar ?? HERO_PLACEHOLDER_AVATAR}
                    interactive
                    motion="hover"
                    size={48}
                  />
                )}
              </div>
              <EmptyTitle>{hasBots ? <T>Pick a bot to chat</T> : <T>No bots yet</T>}</EmptyTitle>
              <EmptyDescription>
                {hasBots ? (
                  <T>Select a bot or group from the sidebar, or create a new one.</T>
                ) : (
                  <T>
                    Create a bot with its own memory and workspace, then connect Feishu or Telegram.
                  </T>
                )}
              </EmptyDescription>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <Button
                  onClick={() => {
                    if (targetEnvId) setNewBotOpen(true);
                    else void navigate({ to: "/settings/bots" });
                  }}
                  size="sm"
                >
                  <PlusIcon className="size-4" />
                  {hasBots ? <T>New bot</T> : <T>Create bot</T>}
                </Button>
                {canCreateGroup ? (
                  <Button onClick={() => setNewRoomOpen(true)} size="sm" variant="outline">
                    <UsersIcon className="size-4" />
                    <T>New group</T>
                  </Button>
                ) : null}
                <Button
                  onClick={() => void navigate({ to: "/settings/bots" })}
                  size="sm"
                  variant={canCreateGroup ? "ghost" : "outline"}
                >
                  <SettingsIcon className="size-4" />
                  <T>Bots & channels</T>
                </Button>
              </div>
            </EmptyHeader>
          </div>
        </Empty>
      </div>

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
    </SidebarInset>
  );
}
