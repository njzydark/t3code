import type { ScopedBotProfile } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import type { ComposerCommandItem } from "../chat/ComposerCommandMenu";

export function isBotWorkspaceProjectId(projectId: string): boolean {
  return projectId.startsWith("bot:") || projectId.startsWith("project:bot:");
}

export function matchComposerBotItems({
  bots,
  environmentId,
  activeShell,
  query,
  botLabel,
}: {
  readonly bots: ReadonlyArray<ScopedBotProfile>;
  readonly environmentId: EnvironmentId;
  readonly activeShell: { readonly id: ThreadId; readonly projectId: ProjectId } | undefined;
  readonly query: string;
  readonly botLabel: string;
}): ReadonlyArray<ComposerCommandItem> {
  const normalizedQuery = query.trim().toLowerCase();
  const currentBotId =
    activeShell !== undefined
      ? (bots.find(
          (entry) =>
            entry.environmentId === environmentId &&
            (entry.profile.workspaceProjectId === activeShell.projectId ||
              entry.bindings.some((binding) => binding.threadId === activeShell.id)),
        )?.profile.id ?? null)
      : null;

  return bots
    .filter((entry) => {
      if (entry.environmentId !== environmentId || !entry.profile.enabled) return false;
      if (currentBotId !== null && entry.profile.id === currentBotId) return false;
      if (normalizedQuery.length === 0) return true;
      return (
        entry.profile.name.toLowerCase().includes(normalizedQuery) ||
        entry.profile.id.toLowerCase().includes(normalizedQuery) ||
        "bot".includes(normalizedQuery)
      );
    })
    .map((entry) => ({
      id: `bot:${entry.environmentId}:${entry.profile.id}`,
      type: "bot" as const,
      botId: entry.profile.id,
      botName: entry.profile.name,
      avatar: entry.profile.avatar,
      label: `@${entry.profile.name}`,
      description:
        entry.profile.systemPromptPrefix?.trim().split(/\r?\n/u)[0]?.slice(0, 80) ||
        `${entry.profile.defaultModelSelection.model} · ${botLabel}`,
    }));
}
