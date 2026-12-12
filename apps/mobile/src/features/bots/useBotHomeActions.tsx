import { useAtomValue } from "@effect/atom-react";
import type { BotId, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { botClients } from "../../state/bots";
import { environmentPresentations } from "../../state/presentation";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { BotAvatar } from "./BotAvatar";
import { BotEditorSheet } from "./BotEditorSheet";

type Target = { readonly environmentId: EnvironmentId; readonly label: string };
type Creation = { readonly kind: "bot" | "group"; readonly target: Target };

const noTargets = Atom.make(null);
const creationTargets = Atom.make((get) => {
  const counts = new Map<EnvironmentId, number>();
  for (const { environmentId } of get(botClients.aggregated).bots) {
    counts.set(environmentId, (counts.get(environmentId) ?? 0) + 1);
  }
  const bot: Target[] = [];
  const group: Target[] = [];
  for (const [environmentId, env] of get(environmentPresentations.presentationsAtom)) {
    if (!env.entry.enabled || env.connection.phase !== "connected" || !env.serverConfig) continue;
    const target = { environmentId, label: env.entry.target.label };
    if (get(botClients.upsertProfile.permissionAtom(environmentId))) bot.push(target);
    if (
      (counts.get(environmentId) ?? 0) >= 2 &&
      get(botClients.upsertRoom.permissionAtom(environmentId))
    ) {
      group.push(target);
    }
  }
  return { bot, group };
});

export function useBotHomeActions(enabled: boolean) {
  const gt = useGT();
  const targets = useAtomValue(enabled ? creationTargets : noTargets);
  const [creating, setCreating] = useState<Creation | null>(null);
  if (!targets) return null;

  const creationItem = (kind: Creation["kind"], title: string, icon: string): AppBarMenuItem => {
    const options = targets[kind];
    const first = options[0];
    if (options.length > 1) {
      return {
        id: kind,
        title,
        icon,
        items: options.map((target) => ({
          id: `${kind}:${target.environmentId}`,
          title: target.label,
          onPress: () => setCreating({ kind, target }),
        })),
      };
    }
    return {
      id: kind,
      title,
      icon,
      disabled: !first,
      onPress: () => {
        if (first) setCreating({ kind, target: first });
      },
    };
  };

  const menu = {
    title: gt`Add`,
    icon: "plus",
    separateBackground: false,
    items: [
      creationItem("bot", gt`New bot`, "person.badge.plus"),
      creationItem("group", gt`New group`, "person.2.badge.plus"),
    ],
  } as const;
  const onClose = () => setCreating(null);
  const canCreate =
    creating !== null &&
    targets[creating.kind].some((target) => target.environmentId === creating.target.environmentId);
  return {
    menu,
    sheet:
      creating?.kind === "bot" ? (
        <BotEditorSheet
          environmentId={creating.target.environmentId}
          availableEnvironments={[creating.target]}
          disabled={!canCreate}
          profile={null}
          onClose={onClose}
        />
      ) : creating?.kind === "group" ? (
        <NewGroupSheet target={creating.target} canCreate={canCreate} onClose={onClose} />
      ) : null,
  };
}

function NewGroupSheet({
  target,
  canCreate,
  onClose,
}: {
  readonly target: Target;
  readonly canCreate: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId } = target;
  const selectDetail = useSelectWorkspaceDetail();
  const upsertRoom = useAtomCommand(botClients.upsertRoom);
  const { bots } = useAtomValue(botClients.aggregated);
  const candidates = bots.filter((entry) => entry.environmentId === environmentId);
  const [name, setName] = useState("");
  const [members, setMembers] = useState<readonly BotId[]>(() =>
    candidates.slice(0, 2).map((entry) => entry.profile.id),
  );
  const [saving, setSaving] = useState(false);
  const candidateIds = new Set(candidates.map(({ profile }) => profile.id));
  const memberBotIds = members.filter((id) => candidateIds.has(id));
  const disabled = saving || !canCreate || !name.trim() || memberBotIds.length < 2;

  async function handleCreateRoom() {
    if (disabled) return;
    setSaving(true);
    const res = await upsertRoom({
      environmentId,
      input: {
        name: name.trim(),
        memberBotIds,
        defaultBotId: memberBotIds[0] ?? null,
        maxRelayHops: 2,
      },
    });
    setSaving(false);
    if (res._tag === "Success") {
      onClose();
      selectDetail({
        name: "BotRoom",
        params: { environmentId, roomId: res.value.room.id },
      });
    }
  }

  return (
    <Sheet dismissDisabled={saving} onClose={onClose} title={gt`New group`}>
      <SheetScrollView className="flex-1" contentContainerClassName="gap-5 px-4 pt-3">
        <ListSection title={gt`Group name`}>
          <View className="p-3">
            <AppTextInput
              accessibilityLabel={gt`Group name`}
              onChangeText={setName}
              placeholder={gt`e.g. Incident War Room`}
              value={name}
            />
          </View>
        </ListSection>
        <ListSection title={`${gt`Members`} · ${target.label}`}>
          {candidates.map(({ profile }, index) => (
            <View
              key={profile.id}
              className={index > 0 ? "border-t border-border-subtle" : undefined}
            >
              <ListRow
                leading={<BotAvatar avatar={profile.avatar} size={24} />}
                label={profile.name}
                selected={members.includes(profile.id)}
                onPress={() =>
                  setMembers((prev) =>
                    prev.includes(profile.id)
                      ? prev.filter((id) => id !== profile.id)
                      : [...prev, profile.id],
                  )
                }
              />
            </View>
          ))}
        </ListSection>
        <Button
          disabled={disabled}
          label={gt`Create group`}
          onPress={() => void handleCreateRoom()}
          tone="primary"
        />
      </SheetScrollView>
    </Sheet>
  );
}
