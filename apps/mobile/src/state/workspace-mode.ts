import { runAtomCommand, type AtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import type { MobileWorkspaceMode, Preferences } from "../persistence/mobile-preferences";

export type { MobileWorkspaceMode };

export const DEFAULT_MOBILE_WORKSPACE_MODE: MobileWorkspaceMode = "code";

export function normalizeMobileWorkspaceMode(value: unknown): MobileWorkspaceMode {
  return value === "bot" ? "bot" : DEFAULT_MOBILE_WORKSPACE_MODE;
}

interface PendingWorkspaceMode {
  readonly mode: MobileWorkspaceMode;
  readonly version: number;
}

/**
 * Derives workspace mode from persisted mobile preferences while keeping explicit
 * user switches synchronous across pre-hydration and in-flight writes.
 */
export function createMobileWorkspaceModeState<E>(options: {
  readonly preferencesAtom: Atom.Atom<AsyncResult.AsyncResult<Preferences, E>>;
  readonly savePreferences: AtomCommand<Partial<Preferences>, Preferences, E>;
}) {
  const pendingModeAtom = Atom.make<PendingWorkspaceMode | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("mobile:workspace-mode:pending"),
  );
  let nextVersion = 0;

  const workspaceModeAtom = Atom.make((get): MobileWorkspaceMode => {
    const pending = get(pendingModeAtom);
    if (pending !== null) {
      return pending.mode;
    }
    const preferences = get(options.preferencesAtom);
    return AsyncResult.isSuccess(preferences)
      ? normalizeMobileWorkspaceMode(preferences.value.workspaceMode)
      : DEFAULT_MOBILE_WORKSPACE_MODE;
  }).pipe(Atom.keepAlive, Atom.withLabel("mobile:workspace-mode"));

  const setWorkspaceMode = (registry: AtomRegistry.AtomRegistry, mode: MobileWorkspaceMode) => {
    const next = normalizeMobileWorkspaceMode(mode);
    const version = ++nextVersion;
    registry.set(pendingModeAtom, { mode: next, version });
    return runAtomCommand(
      registry,
      options.savePreferences,
      { workspaceMode: next },
      { reportFailure: false },
    ).finally(() => {
      if (registry.get(pendingModeAtom)?.version === version) {
        registry.set(pendingModeAtom, null);
      }
    });
  };

  return { workspaceModeAtom, setWorkspaceMode } as const;
}
