import { isBotWorkspaceProjectId } from "@t3tools/contracts";
import { createBotAtoms, botScopedKey } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { resolveStorage, type StateStorage } from "../lib/storage";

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
    isBotWorkspaceProjectId(projectId) ||
    workspaceProjectKeys?.has(botScopedKey(environmentId, projectId)) === true
  );
}

export type SidebarWorkspaceMode = "code" | "bot";

export const DEFAULT_SIDEBAR_WORKSPACE_MODE: SidebarWorkspaceMode = "code";
export const SIDEBAR_WORKSPACE_MODE_STORAGE_KEY = "t3code:sidebar-workspace-mode";

export function parseSidebarWorkspaceMode(value: unknown): SidebarWorkspaceMode {
  return value === "bot" ? "bot" : DEFAULT_SIDEBAR_WORKSPACE_MODE;
}

interface SidebarWorkspaceModeState {
  readonly mode: SidebarWorkspaceMode;
  readonly setMode: (mode: SidebarWorkspaceMode) => void;
  readonly toggleMode: () => void;
}

function readBrowserLocalStorage(): Partial<StateStorage> | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function createSafeJsonStateStorage(
  storage: Partial<StateStorage> | null | undefined,
): StateStorage {
  const resolved = resolveStorage(storage);
  return {
    getItem: (name) => {
      try {
        const raw = resolved.getItem(name);
        if (typeof raw !== "string") return null;
        JSON.parse(raw);
        return raw;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      try {
        resolved.setItem(name, value);
      } catch {
        // Ignore storage errors so switching workspace mode still succeeds in memory.
      }
    },
    removeItem: (name) => {
      try {
        resolved.removeItem(name);
      } catch {
        // Ignore storage errors.
      }
    },
  };
}

export function createSidebarWorkspaceModeStore(storage?: Partial<StateStorage> | null) {
  return create<SidebarWorkspaceModeState>()(
    persist(
      (set) => ({
        mode: DEFAULT_SIDEBAR_WORKSPACE_MODE,
        setMode: (mode) => set({ mode: parseSidebarWorkspaceMode(mode) }),
        toggleMode: () => set((state) => ({ mode: state.mode === "code" ? "bot" : "code" })),
      }),
      {
        name: SIDEBAR_WORKSPACE_MODE_STORAGE_KEY,
        storage: createJSONStorage(() => createSafeJsonStateStorage(storage)),
        partialize: (state) => ({ mode: state.mode }),
        merge: (persistedState, currentState) => ({
          ...currentState,
          mode: parseSidebarWorkspaceMode(
            typeof persistedState === "object" && persistedState !== null
              ? (persistedState as { readonly mode?: unknown }).mode
              : undefined,
          ),
        }),
      },
    ),
  );
}

export const useSidebarWorkspaceModeStore =
  createSidebarWorkspaceModeStore(readBrowserLocalStorage());
