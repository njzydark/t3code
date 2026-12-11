import { useAtomValue } from "@effect/atom-react";
import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BotProfile,
  BotRoomId,
  BotRoomMessage,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon, PencilIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import type { MarkdownExtensions } from "../../markdown/wordsHast";
import { botClients, useSidebarWorkspaceModeStore } from "../../state/bots";
import { useVisibleThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { BotAvatar, BotAvatarGroup } from "./BotAvatar";
import { BotRoomDialog } from "./BotRoomDialog";

const ROOM_USER_MESSAGE_MARKDOWN: MarkdownExtensions = {
  userMessage: true,
  leadingWhitespace: true,
};
const ROOM_BUBBLE_CHIP_CLASS_NAME =
  "[&_[data-slot=context-chip]]:[--context-chip-message-ink:var(--context-chip-message)]";

export function BotRoomView({
  environmentId,
  roomId,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: BotRoomId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const aggregated = useAtomValue(botClients.aggregated);
  const visibleShells = useVisibleThreadShells();
  const listRoomMessages = useAtomCommand(botClients.listRoomMessages, { reportFailure: false });
  const sendRoomMessage = useAtomCommand(botClients.sendRoomMessage, { reportFailure: false });
  const deleteRoom = useAtomCommand(botClients.deleteRoom, { reportFailure: false });

  const scopedRoom =
    aggregated.rooms.find(
      (entry) => entry.environmentId === environmentId && entry.room.id === roomId,
    ) ?? null;
  const envBots = aggregated.bots
    .filter((entry) => entry.environmentId === environmentId)
    .map((entry) => entry.profile);
  const profileById = new Map<string, BotProfile>(envBots.map((p) => [p.id, p]));

  const [messages, setMessages] = useState<ReadonlyArray<BotRoomMessage>>([]);
  const [loadedRoomKey, setLoadedRoomKey] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const roomKey = `${environmentId}:${roomId}`;
  const loading = loadedRoomKey !== roomKey;
  const visibleMessages = loading ? [] : messages;

  // Sync room messages whenever the room changes or a live bot snapshot updates (e.g. a bot reply settles).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches RPC room message history when live bot snapshot pushes updates
  useEffect(() => {
    let active = true;
    const limit = aggregated ? 100 : 100;
    void listRoomMessages({ environmentId, input: { roomId, limit } }).then((res) => {
      if (!active) return;
      if (res._tag === "Success") {
        setMessages(res.value.messages);
      }
      setLoadedRoomKey(`${environmentId}:${roomId}`);
    });
    return () => {
      active = false;
    };
  }, [environmentId, roomId, listRoomMessages, aggregated]);

  const lastVisibleMessage = visibleMessages.at(-1);
  const scrollSignal = lastVisibleMessage
    ? `${visibleMessages.length}:${lastVisibleMessage.id}:${lastVisibleMessage.status}:${lastVisibleMessage.text.length}`
    : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the room timeline scrolled to the latest message or settled bot reply
  useEffect(() => {
    if (scrollSignal.length > 0) {
      scrollEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
    }
  }, [scrollSignal]);

  const resizeTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending || !scopedRoom) return;
    setSending(true);
    setDraft("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    const res = await sendRoomMessage({
      environmentId,
      input: { roomId, text },
    });
    setSending(false);
    if (res._tag === "Failure") {
      setDraft(text);
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not send message`,
            description: String(squashAtomCommandFailure(res)),
          }),
        );
      }
      return;
    }
    setMessages((prev) => [...prev, res.value.message, ...res.value.triggeredMessages]);
  };

  const handleInsertMention = (botName: string) => {
    const token = `@${botName} `;
    setDraft((prev) =>
      prev.length === 0 || prev.endsWith(" ") ? `${prev}${token}` : `${prev} ${token}`,
    );
    inputRef.current?.focus();
  };

  const handleInspectThread = (threadId: ThreadId) => {
    useSidebarWorkspaceModeStore.getState().setMode("bot");
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  const handleDeleteRoom = async () => {
    if (!scopedRoom) return;
    const confirmText = `${gt`Delete room "${{ name: scopedRoom.room.name }}"?`}\n${gt`Room history will be removed. Individual bot workspaces stay intact.`}`;
    const ok =
      (await requestConfirmDialog(confirmText, { variant: "destructive" })) ??
      window.confirm(confirmText);
    if (!ok) return;
    const res = await deleteRoom({ environmentId, input: { id: roomId } });
    if (res._tag === "Success") {
      useSidebarWorkspaceModeStore.getState().setMode("bot");
      void navigate({ to: "/", replace: true });
    }
  };

  const contentArea = workspaceAreaProps("room", 1, scopedRoom?.room.name ?? gt`Group room`);

  if (!scopedRoom) {
    return (
      <SidebarInset
        {...contentArea}
        className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
        role="main"
      >
        <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader className="bg-background" electron={isElectron} />
          <Empty className="flex-1" size="hero">
            <EmptyHeader className="max-w-md">
              <UsersIcon className="mx-auto mb-3 size-8 text-muted-foreground/60" />
              <EmptyTitle>
                <T>Group room not found</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>This group may have been deleted or its environment is disconnected.</T>
              </EmptyDescription>
              <div className="mt-5 flex justify-center">
                <Button
                  onClick={() => {
                    useSidebarWorkspaceModeStore.getState().setMode("bot");
                    void navigate({ to: "/", replace: true });
                  }}
                  size="sm"
                  variant="outline"
                >
                  <T>Back to bots</T>
                </Button>
              </div>
            </EmptyHeader>
          </Empty>
        </div>
      </SidebarInset>
    );
  }

  const canSend = !sending && draft.trim().length > 0;
  const roomShellByBotId = new Map(
    visibleShells
      .filter(
        (shell) =>
          shell.environmentId === environmentId &&
          String(shell.id).startsWith(`bot-room:${roomId}:`),
      )
      .map((shell) => [String(shell.id).slice(`bot-room:${roomId}:`.length), shell] as const),
  );
  const runningMessageBotIds = new Set(
    visibleMessages
      .filter((msg) => msg.status === "running" && msg.senderBotId !== null)
      .map((msg) => msg.senderBotId!),
  );
  const memberStateById = new Map<string, BotAvatarVisualState>(
    scopedRoom.members.map((member) => {
      if (!member.enabled) {
        return [member.id, "sleep"] as const;
      }
      const shell = roomShellByBotId.get(member.id);
      if (shell?.hasPendingApprovals || shell?.hasPendingUserInput) {
        return [member.id, "alert"] as const;
      }
      const runStatus = shell?.latestRun?.status;
      const shellActive =
        runStatus === "queued" ||
        runStatus === "preparing" ||
        runStatus === "starting" ||
        runStatus === "running" ||
        runStatus === "waiting";
      if (runningMessageBotIds.has(member.id) || shellActive) {
        return [member.id, "thinking"] as const;
      }
      if (runStatus === "failed") {
        return [member.id, "error"] as const;
      }
      return [member.id, "idle"] as const;
    }),
  );
  const alertMembers = scopedRoom.members.filter((m) => memberStateById.get(m.id) === "alert");
  const thinkingMembers = scopedRoom.members.filter((m) => {
    const memberState = memberStateById.get(m.id);
    return memberState === "thinking" || memberState === "working";
  });

  return (
    <SidebarInset
      {...contentArea}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
      role="main"
    >
      <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader className="justify-between bg-background" electron={isElectron}>
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex shrink-0 items-center">
              {scopedRoom.members.slice(0, 5).map((member, index) => {
                const state = memberStateById.get(member.id) ?? "idle";
                const isLiving = member.avatar.kind === "living" || member.avatar.kind === "bloub";
                return (
                  <SharedTooltipTrigger
                    key={member.id}
                    label={member.name}
                    render={
                      <span
                        className={cn(
                          "relative inline-flex",
                          isLiving ? "overflow-visible" : "rounded-full ring-2 ring-background",
                          index > 0 && "-ml-1.5",
                          state !== "idle" && "z-10",
                        )}
                      />
                    }
                  >
                    <BotAvatar avatar={member.avatar} interactive={false} size={24} state={state} />
                  </SharedTooltipTrigger>
                );
              })}
            </div>
            <h1 className="truncate text-sm font-medium text-foreground">{scopedRoom.room.name}</h1>
            {alertMembers.length > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-warning-foreground">
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-warning motion-safe:animate-status-pulse"
                />
                <T>Needs approval</T>
              </span>
            ) : thinkingMembers.length > 0 ? (
              <span className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-info">
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-info motion-safe:animate-status-pulse"
                />
                <span className="truncate">
                  <T>
                    <Var>{thinkingMembers.map((m) => m.name).join(", ")}</Var> replying…
                  </T>
                </span>
              </span>
            ) : (
              <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                {scopedRoom.members.map((m) => `@${m.name}`).join(" · ")}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
            <Button
              aria-label={gt`Edit room`}
              onClick={() => setEditOpen(true)}
              size="icon-sm"
              variant="ghost"
            >
              <PencilIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={gt`Delete room`}
              onClick={() => void handleDeleteRoom()}
              size="icon-sm"
              variant="ghost"
            >
              <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
            </Button>
          </div>
        </WorkspacePageHeader>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-4 py-6">
          <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-5">
            {loading ? (
              <div className="flex items-center justify-center py-12 text-muted-foreground">
                <Spinner />
              </div>
            ) : visibleMessages.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-16 text-center">
                <BotAvatarGroup
                  interactive
                  max={5}
                  members={scopedRoom.members}
                  motion="hover"
                  ringColor="var(--background)"
                  ringWidth={2}
                  size={40}
                />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">{scopedRoom.room.name}</p>
                  <p className="max-w-md text-xs text-muted-foreground">
                    <T>
                      Mention one or more bots with @Name to run them in parallel, or send a message
                      directly to the default responder.
                    </T>
                  </p>
                </div>
              </div>
            ) : (
              visibleMessages.map((msg) => {
                const isUser = msg.senderKind === "user";
                const botProfile = msg.senderBotId ? profileById.get(msg.senderBotId) : undefined;
                if (isUser) {
                  return (
                    <div className="flex justify-end" key={msg.id}>
                      <div
                        className={cn(
                          "max-w-[80%] rounded-2xl bg-message p-3 text-sm text-message-foreground",
                          ROOM_BUBBLE_CHIP_CLASS_NAME,
                        )}
                      >
                        <ChatMarkdown
                          className="text-message-foreground user-message-markdown"
                          cwd={undefined}
                          environmentId={environmentId}
                          extensions={ROOM_USER_MESSAGE_MARKDOWN}
                          lineBreaks
                          parseRawHtml={false}
                          text={msg.text}
                        />
                      </div>
                    </div>
                  );
                }
                return (
                  <div className="flex items-start gap-2.5" key={msg.id}>
                    {botProfile ? (
                      <BotAvatar
                        avatar={botProfile.avatar}
                        className="mt-0.5 shrink-0"
                        size={24}
                        state={
                          msg.status === "running"
                            ? "thinking"
                            : msg.status === "failed"
                              ? "error"
                              : "idle"
                        }
                      />
                    ) : (
                      <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
                        {msg.senderLabel.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-foreground">
                          {msg.senderLabel}
                        </span>
                        {msg.hopDepth > 0 ? (
                          <Badge size="sm" variant="secondary">
                            <T>
                              Relay #<Var>{msg.hopDepth}</Var>
                            </T>
                          </Badge>
                        ) : null}
                        {msg.status === "running" ? (
                          <span className="inline-flex items-center gap-1 text-2xs text-info">
                            <Spinner className="size-3" />
                            <T>Thinking…</T>
                          </span>
                        ) : msg.status === "failed" ? (
                          <Badge size="sm" variant="error">
                            <T>Failed</T>
                          </Badge>
                        ) : null}
                        {msg.dispatchedThreadId ? (
                          <button
                            className="ms-auto inline-flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground transition-colors hover:text-foreground"
                            onClick={() => handleInspectThread(msg.dispatchedThreadId!)}
                            type="button"
                          >
                            <ExternalLinkIcon className="size-3" />
                            <T>Inspect thread</T>
                          </button>
                        ) : null}
                      </div>
                      {msg.text.trim().length > 0 ? (
                        <div className="text-sm">
                          <ChatMarkdown
                            cwd={undefined}
                            environmentId={environmentId}
                            text={msg.text}
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )}
            <div ref={scrollEndRef} />
          </div>
        </div>

        <div className="shrink-0 px-3 pt-1 pb-3 sm:px-5 sm:pb-4">
          <ComposerSurface.Shell>
            <ComposerSurface.Host>
              <div className={composerMainSurfaceClassName()}>
                <div className="rounded-2xl">
                  <textarea
                    className="block max-h-40 min-h-11 w-full resize-none border-0 bg-transparent px-3.5 pt-3 pb-1.5 text-sm leading-relaxed text-foreground placeholder:text-placeholder focus:outline-none"
                    disabled={sending}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      resizeTextarea(event.currentTarget);
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder={gt`Message this room… Use @BotName to address specific bots`}
                    ref={inputRef}
                    rows={1}
                    value={draft}
                  />

                  <div className="flex items-center justify-between gap-2 px-2 pb-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                      {scopedRoom.members.map((member) => {
                        const memberState = memberStateById.get(member.id) ?? "idle";
                        return (
                          <button
                            className={cn(
                              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2 text-xs font-medium transition-colors hover:bg-accent hover:text-foreground",
                              memberState === "alert"
                                ? "text-warning-foreground"
                                : memberState === "thinking"
                                  ? "text-info"
                                  : "text-muted-foreground",
                            )}
                            key={member.id}
                            onClick={() => handleInsertMention(member.name)}
                            type="button"
                          >
                            <BotAvatar
                              avatar={member.avatar}
                              interactive={false}
                              motion={memberState === "idle" ? "off" : "always"}
                              size={16}
                              state={memberState}
                            />
                            <span className="truncate">@{member.name}</span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      aria-label={gt`Send message`}
                      className="relative isolate flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-message-action text-message-action-foreground shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:shadow-message-action/24 enabled:inset-shadow-control-highlight hover:scale-105 hover:bg-message-action-hover active:inset-shadow-control-pressed active:shadow-none disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none disabled:hover:scale-100 [&_svg]:pointer-events-none"
                      disabled={!canSend}
                      onClick={() => void handleSend()}
                      type="button"
                    >
                      {sending ? (
                        <Spinner aria-hidden="true" size="sm" />
                      ) : (
                        <svg
                          aria-hidden="true"
                          fill="none"
                          height="14"
                          viewBox="0 0 14 14"
                          width="14"
                        >
                          <path
                            d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                            stroke="currentColor"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="1.8"
                          />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
        </div>

        <Dialog onOpenChange={setEditOpen} open={editOpen}>
          <DialogPopup className="max-w-lg">
            {editOpen ? (
              <BotRoomDialog
                environmentId={environmentId}
                onClose={() => setEditOpen(false)}
                profiles={envBots}
                room={scopedRoom.room}
              />
            ) : null}
          </DialogPopup>
        </Dialog>
      </div>
    </SidebarInset>
  );
}
