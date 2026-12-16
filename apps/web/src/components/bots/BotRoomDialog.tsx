import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { BotId, BotProfile, BotRoom, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { botClients } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotFormField } from "./BotProfileDialog";

export interface BotRoomDialogProps {
  readonly environmentId: EnvironmentId;
  readonly profiles: ReadonlyArray<BotProfile>;
  readonly room: BotRoom | null;
  readonly onSaved?: (room: BotRoom) => void;
  readonly onClose: () => void;
}

export function BotRoomDialog({
  environmentId,
  profiles,
  room,
  onSaved,
  onClose,
}: BotRoomDialogProps) {
  const gt = useGT();
  const upsertRoom = useAtomCommand(botClients.upsertRoom, { reportFailure: false });
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState(room?.name ?? "");
  const [memberBotIds, setMemberBotIds] = useState<ReadonlyArray<BotId>>(
    room?.memberBotIds ?? profiles.slice(0, 2).map((p) => p.id),
  );
  const [defaultBotId, setDefaultBotId] = useState<BotId | null>(
    room?.defaultBotId ?? profiles[0]?.id ?? null,
  );
  const [maxRelayHops, setMaxRelayHops] = useState<number>(room?.maxRelayHops ?? 2);
  const [groupSoul, setGroupSoul] = useState(room?.groupSoul ?? "");

  const toggleMember = (botId: BotId) => {
    setMemberBotIds((prev) => {
      const next = prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId];
      if (defaultBotId && !next.includes(defaultBotId)) {
        setDefaultBotId(next[0] ?? null);
      } else if (!defaultBotId && next.length > 0) {
        setDefaultBotId(next[0]!);
      }
      return next;
    });
  };

  const selectedMembers = profiles.filter((p) => memberBotIds.includes(p.id));
  const selectedDefault = selectedMembers.find((p) => p.id === defaultBotId) ?? selectedMembers[0];

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed || memberBotIds.length === 0 || saving) return;
    setSaving(true);
    const res = await upsertRoom({
      environmentId,
      input: {
        ...(room ? { id: room.id } : {}),
        name: trimmed,
        memberBotIds: [...memberBotIds],
        defaultBotId: selectedDefault?.id ?? null,
        groupSoul: groupSoul.trim() || null,
        maxRelayHops,
      },
    });
    setSaving(false);
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not save room`,
            description: String(squashAtomCommandFailure(res)),
          }),
        );
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: room ? gt`Room updated` : gt`Room created`,
    });
    onSaved?.(res.value.room);
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{room ? gt`Edit group room` : gt`New group room`}</DialogTitle>
        <DialogDescription>
          <T>
            Bring multiple bots into one shared conversation. Mention @BotName to route in parallel
            or let bots hand off to each other.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <fieldset className="min-w-0 space-y-4" disabled={saving}>
          <BotFormField htmlFor="bot-room-name" label={gt`Room name`}>
            <Input
              id="bot-room-name"
              onChange={(event) => setName(event.target.value)}
              placeholder={gt`e.g. Incident War Room`}
              size="sm"
              value={name}
            />
          </BotFormField>

          <BotFormField hint={gt`Select at least 1 bot`} label={gt`Member bots`}>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {profiles.map((profile) => {
                const selected = memberBotIds.includes(profile.id);
                return (
                  <button
                    className={cn(
                      "flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors",
                      selected
                        ? "border-foreground/50 bg-accent text-foreground"
                        : "border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                    key={profile.id}
                    onClick={() => toggleMember(profile.id)}
                    type="button"
                  >
                    <BotAvatar
                      avatar={profile.avatar}
                      className="shrink-0"
                      interactive={false}
                      motion="off"
                      size={22}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{profile.name}</span>
                    {selected ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                  </button>
                );
              })}
            </div>
          </BotFormField>

          <div className="grid gap-3 sm:grid-cols-2">
            <BotFormField
              hint={gt`When no @mention`}
              htmlFor="bot-room-default-bot"
              label={gt`Default responder`}
            >
              <Select
                disabled={selectedMembers.length === 0}
                onValueChange={(value) => {
                  if (value) setDefaultBotId(value as BotId);
                }}
                value={selectedDefault?.id ?? ""}
              >
                <SelectTrigger id="bot-room-default-bot" size="sm">
                  <SelectValue>{selectedDefault?.name ?? gt`None`}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {selectedMembers.map((member) => (
                    <SelectItem key={member.id} value={member.id}>
                      {member.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </BotFormField>

            <BotFormField
              hint={gt`Bot-to-bot @mentions`}
              htmlFor="bot-room-max-hops"
              label={gt`Max auto-relay hops`}
            >
              <Select
                onValueChange={(value) => {
                  if (value !== null) setMaxRelayHops(Number(value));
                }}
                value={String(maxRelayHops)}
              >
                <SelectTrigger id="bot-room-max-hops" size="sm">
                  <SelectValue>{String(maxRelayHops)}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {[0, 1, 2, 3, 4, 5].map((hop) => (
                    <SelectItem key={hop} value={String(hop)}>
                      {hop === 0 ? gt`0 (Manual only)` : String(hop)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </BotFormField>
          </div>

          <BotFormField
            hint={gt`Optional shared room rules`}
            htmlFor="bot-room-soul"
            label={gt`Group rules (GROUP_SOUL)`}
          >
            <Textarea
              className="max-h-36 overflow-y-auto"
              id="bot-room-soul"
              onChange={(event) => setGroupSoul(event.target.value)}
              placeholder={gt`e.g. Coordinator summarizes first, then asks @Reviewer to audit before concluding.`}
              rows={3}
              value={groupSoul}
            />
          </BotFormField>
        </fieldset>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button disabled={saving} size="sm" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          disabled={saving || !name.trim() || memberBotIds.length === 0}
          onClick={() => void handleSubmit()}
          size="sm"
        >
          {room ? gt`Save room` : gt`Create room`}
        </Button>
      </DialogFooter>
    </>
  );
}
