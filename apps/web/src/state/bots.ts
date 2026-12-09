import { createBotAtoms, botScopedKey } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";

export const botClients = createBotAtoms({
  runtime: connectionAtomRuntime,
  catalog: environmentCatalog.catalogValueAtom,
});

export function isBotWorkspaceProject(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  workspaceProjectKeys?: ReadonlySet<string>,
): boolean {
  return (
    projectId.startsWith("bot:") ||
    projectId.startsWith("project:bot:") ||
    workspaceProjectKeys?.has(botScopedKey(environmentId, projectId)) === true
  );
}

export type SidebarWorkspaceMode = "code" | "bot";

interface SidebarWorkspaceModeState {
  readonly mode: SidebarWorkspaceMode;
  readonly setMode: (mode: SidebarWorkspaceMode) => void;
  readonly toggleMode: () => void;
}

export const useSidebarWorkspaceModeStore = create<SidebarWorkspaceModeState>()(
  persist(
    (set) => ({
      mode: "code",
      setMode: (mode) => set({ mode }),
      toggleMode: () => set((state) => ({ mode: state.mode === "code" ? "bot" : "code" })),
    }),
    { name: "t3code:sidebar-workspace-mode" },
  ),
);
