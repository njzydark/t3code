import { RegistryContext } from "@effect/atom-react";
import { createBotAtoms } from "@t3tools/client-runtime/state/bots";
import { use } from "react";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";
import {
  createMobileWorkspaceModeState,
  DEFAULT_MOBILE_WORKSPACE_MODE,
  normalizeMobileWorkspaceMode,
  type MobileWorkspaceMode,
} from "./workspace-mode";

export { DEFAULT_MOBILE_WORKSPACE_MODE, normalizeMobileWorkspaceMode, type MobileWorkspaceMode };

const mobileWorkspaceModeState = createMobileWorkspaceModeState({
  preferencesAtom: mobilePreferencesAtom,
  savePreferences: saveMobilePreferences,
});

export const mobileWorkspaceModeAtom = mobileWorkspaceModeState.workspaceModeAtom;
export const setMobileWorkspaceMode = mobileWorkspaceModeState.setWorkspaceMode;

export function useSetMobileWorkspaceMode() {
  const registry = use(RegistryContext);
  return (mode: MobileWorkspaceMode) => {
    void setMobileWorkspaceMode(registry, mode);
  };
}

export const botClients = createBotAtoms({
  runtime: connectionAtomRuntime,
  catalog: environmentCatalog.catalogValueAtom,
});
