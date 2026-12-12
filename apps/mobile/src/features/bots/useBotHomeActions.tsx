import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { BotId, EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { botClients } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { openSettings } from "../settings/settings-navigation";
import { BotAvatar } from "./BotAvatar";

const noTarget = Atom.make(null);
const groupTarget = Atom.make((get) => {
  const counts = new Map<EnvironmentId, number>();
  for (const { environmentId } of get(botClients.aggregated).bots) {
    counts.set(environmentId, (counts.get(environmentId) ?? 0) + 1);
  }
  for (const [id, count] of counts) {
    if (count >= 2 && get(botClients.upsertRoom.permissionAtom(id))) return id;
  }
  return null;
});

export function useBotHomeActions(enabled: boolean) {
  const gt = useGT();
  const navigation = useNavigation();
  const target = useAtomValue(enabled ? groupTarget : noTarget);
  const [creatingIn, setCreatingIn] = useState<EnvironmentId | null>(null);
  if (!enabled) return null;
  const settings = {
    identifier: "workspace-bots-settings",
    accessibilityLabel: gt`Bots & channels settings`,
    icon: "gearshape",
    onPress: () => openSettings(navigation, "SettingsBots"),
  } as const;
  const create = {
    identifier: "workspace-bots-new-group",
    accessibilityLabel: gt`New group`,
    icon: "person.2.badge.plus",
    onPress: () => setCreatingIn(target),
  } as const;
  return {
    actions: target ? [create, settings] : [settings],
    sheet: creatingIn ? (
      <NewGroupSheet environmentId={creatingIn} onClose={() => setCreatingIn(null)} />
    ) : null,
  };
}

function NewGroupSheet({
  environmentId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const upsertRoom = useAtomCommand(botClients.upsertRoom);
  const canCreate = useAtomValue(botClients.upsertRoom.permissionAtom(environmentId));
  const { bots } = useAtomValue(botClients.aggregated);
  const candidates = bots.filter((entry) => entry.environmentId === environmentId);
  const [name, setName] = useState("");
  const [members, setMembers] = useState<readonly BotId[]>(() =>
    candidates.slice(0, 2).map((entry) => entry.profile.id),
  );
  const [saving, setSaving] = useState(false);
  const candidateIds = new Set(candidates.map(({ profile }) => profile.id));
  const memberBotIds = members.filter((id) => candidateIds.has(id));
  const disabled =
    saving || !canCreate || candidates.length < 2 || !name.trim() || !memberBotIds.length;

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
        <ListSection title={gt`Members`}>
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
