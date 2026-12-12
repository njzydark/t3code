import { RegistryContext } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  botScopedKey,
  canOpenBotMainThread,
  type ScopedBotProfile,
} from "@t3tools/client-runtime/state/bots";
import type { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { use, useLayoutEffect, useRef } from "react";

import { useStableCallback } from "../../lib/useStableCallback";
import { botClients } from "../../state/bots";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export function useOpenBotThread(
  select: (environmentId: EnvironmentId, threadId: ThreadId) => void,
  visible = true,
) {
  const registry = use(RegistryContext);
  const navigation = useNavigation();
  const open = useAtomCommand(botClients.openMainThread, { reportFailure: false });
  const pending = useRef<{ key: string } | null>(null);
  const cancel = useStableCallback(() => {
    pending.current = null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard late RPC results when the list is covered or unmounted
  useLayoutEffect(() => (visible ? cancel : undefined), [cancel, visible]);

  const openBot = useStableCallback(
    async (environmentId: EnvironmentId, botId: BotId, resultThreadId?: ThreadId) => {
      const current = () =>
        registry
          .get(botClients.aggregated)
          .bots.find((bot) => bot.environmentId === environmentId && bot.profile.id === botId);
      const bot = current();
      if (!bot || !visible) return;
      if (resultThreadId) {
        cancel();
        select(environmentId, resultThreadId);
        return;
      }
      const allowed = () => registry.get(botClients.openMainThread.permissionAtom(environmentId));
      if (!allowed()) return;
      const valid = (profile: ScopedBotProfile, threadId: ThreadId) => {
        const shell = registry.get(
          environmentThreadShells.threadShellAtom({ environmentId, threadId }),
        );
        // A restored thread can reappear before the next full snapshot clears its removal.
        if (
          !shell &&
          registry.get(environmentShell.stateValueAtom(environmentId)).removedAt.has(threadId)
        )
          return false;
        return canOpenBotMainThread(profile, threadId, shell);
      };
      const home = bot.profile.mainThreadId;
      if (home && valid(bot, home)) {
        cancel();
        select(environmentId, home);
        return;
      }
      const key = botScopedKey(environmentId, botId);
      if (pending.current?.key === key) return;
      const request = { key };
      pending.current = request;
      const route = navigation.getState()?.routes.at(-1);
      const res = await open({ environmentId, input: { botId } });
      if (pending.current !== request) return;
      cancel();
      if (res._tag !== "Success" || navigation.getState()?.routes.at(-1) !== route || !allowed())
        return;
      const latest = current();
      if (!latest || latest.profile.workspaceProjectId !== res.value.projectId) return;
      const target =
        latest.profile.mainThreadId !== home ? latest.profile.mainThreadId : res.value.threadId;
      if (target && valid(latest, target)) select(environmentId, target);
    },
  );
  return { openBot, cancel };
}
