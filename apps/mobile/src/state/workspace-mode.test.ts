import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  return {
    runtime: { runPromise: vi.fn() },
    layer: Layer.empty,
  };
});

import * as MobilePreferences from "../persistence/mobile-preferences";
import { createMobilePreferencesState } from "./preferences";
import {
  createMobileWorkspaceModeState,
  DEFAULT_MOBILE_WORKSPACE_MODE,
  normalizeMobileWorkspaceMode,
} from "./workspace-mode";

function makeWorkspaceModeHarness(options: {
  readonly load: Effect.Effect<
    MobilePreferences.Preferences,
    MobilePreferences.MobilePreferencesLoadError
  >;
  readonly savePatch: (
    patch: Partial<MobilePreferences.Preferences>,
  ) => Effect.Effect<MobilePreferences.Preferences, MobilePreferences.MobilePreferencesSaveError>;
}) {
  const service = MobilePreferences.MobilePreferencesStore.of({
    load: options.load,
    savePatch: options.savePatch,
    update: (transform) =>
      options.load.pipe(
        Effect.flatMap((current) => options.savePatch(transform(current))),
        Effect.mapError((cause) =>
          cause._tag === "MobilePreferencesSaveError"
            ? cause
            : new MobilePreferences.MobilePreferencesSaveError({ cause }),
        ),
      ),
  });
  const preferencesState = createMobilePreferencesState(
    Atom.runtime(Layer.succeed(MobilePreferences.MobilePreferencesStore, service)),
  );
  const workspaceModeState = createMobileWorkspaceModeState({
    preferencesAtom: preferencesState.preferencesAtom,
    savePreferences: preferencesState.savePreferences,
  });
  return { preferencesState, workspaceModeState } as const;
}

describe("mobile workspace mode persistence", () => {
  it("normalizes unknown values to the default code mode", () => {
    expect(normalizeMobileWorkspaceMode("bot")).toBe("bot");
    expect(normalizeMobileWorkspaceMode("code")).toBe("code");
    expect(normalizeMobileWorkspaceMode("unknown")).toBe(DEFAULT_MOBILE_WORKSPACE_MODE);
    expect(normalizeMobileWorkspaceMode(null)).toBe(DEFAULT_MOBILE_WORKSPACE_MODE);
    expect(normalizeMobileWorkspaceMode(undefined)).toBe(DEFAULT_MOBILE_WORKSPACE_MODE);
    expect(normalizeMobileWorkspaceMode(42)).toBe(DEFAULT_MOBILE_WORKSPACE_MODE);
  });

  it.effect("defaults to code on first launch without writing back to storage", () =>
    Effect.gen(function* () {
      const savePatch = vi.fn((patch: Partial<MobilePreferences.Preferences>) =>
        Effect.succeed({ ...patch }),
      );
      const { preferencesState, workspaceModeState } = makeWorkspaceModeHarness({
        load: Effect.succeed({}),
        savePatch,
      });

      const registry = AtomRegistry.make();
      const unmount = registry.mount(workspaceModeState.workspaceModeAtom);
      yield* AtomRegistry.getResult(registry, preferencesState.preferencesAtom, {
        suspendOnWaiting: true,
      });

      expect(registry.get(workspaceModeState.workspaceModeAtom)).toBe("code");
      expect(savePatch).not.toHaveBeenCalled();

      unmount();
      registry.dispose();
    }),
  );

  it.effect("persists mode switches and restores the last mode across cold starts", () =>
    Effect.gen(function* () {
      let persisted: MobilePreferences.Preferences = { baseFontSize: 16 };
      const storeOptions = {
        load: Effect.sync(() => persisted),
        savePatch: (patch: Partial<MobilePreferences.Preferences>) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...patch };
            return persisted;
          }),
      };

      // Session 1: switch to bot mode and persist.
      const session1 = makeWorkspaceModeHarness(storeOptions);
      const registry1 = AtomRegistry.make();
      const unmount1 = registry1.mount(session1.workspaceModeState.workspaceModeAtom);
      yield* AtomRegistry.getResult(registry1, session1.preferencesState.preferencesAtom, {
        suspendOnWaiting: true,
      });
      expect(registry1.get(session1.workspaceModeState.workspaceModeAtom)).toBe("code");

      const switchToBot = session1.workspaceModeState.setWorkspaceMode(registry1, "bot");
      expect(registry1.get(session1.workspaceModeState.workspaceModeAtom)).toBe("bot");
      yield* Effect.promise(() => switchToBot);
      expect(persisted).toEqual({ baseFontSize: 16, workspaceMode: "bot" });
      unmount1();
      registry1.dispose();

      // Session 2 (cold start): restores bot mode without overwriting storage.
      const session2 = makeWorkspaceModeHarness(storeOptions);
      const registry2 = AtomRegistry.make();
      const unmount2 = registry2.mount(session2.workspaceModeState.workspaceModeAtom);
      yield* AtomRegistry.getResult(registry2, session2.preferencesState.preferencesAtom, {
        suspendOnWaiting: true,
      });
      expect(registry2.get(session2.workspaceModeState.workspaceModeAtom)).toBe("bot");

      // Switch back to code mode and verify session 3 restores code mode.
      yield* Effect.promise(() => session2.workspaceModeState.setWorkspaceMode(registry2, "code"));
      expect(persisted).toEqual({ baseFontSize: 16, workspaceMode: "code" });
      unmount2();
      registry2.dispose();

      const session3 = makeWorkspaceModeHarness(storeOptions);
      const registry3 = AtomRegistry.make();
      const unmount3 = registry3.mount(session3.workspaceModeState.workspaceModeAtom);
      yield* AtomRegistry.getResult(registry3, session3.preferencesState.preferencesAtom, {
        suspendOnWaiting: true,
      });
      expect(registry3.get(session3.workspaceModeState.workspaceModeAtom)).toBe("code");
      unmount3();
      registry3.dispose();
    }),
  );

  it.effect("keeps an explicit switch made before hydration finishes without flashing back", () =>
    Effect.gen(function* () {
      let persisted: MobilePreferences.Preferences = { workspaceMode: "code" };
      const releaseLoad = yield* Deferred.make<MobilePreferences.Preferences>();
      const { preferencesState, workspaceModeState } = makeWorkspaceModeHarness({
        load: Deferred.await(releaseLoad),
        savePatch: (patch) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...patch };
            return persisted;
          }),
      });

      const registry = AtomRegistry.make();
      const unmount = registry.mount(workspaceModeState.workspaceModeAtom);
      expect(registry.get(workspaceModeState.workspaceModeAtom)).toBe("code");

      // User switches to bot before initial hydration resolves.
      const savePromise = workspaceModeState.setWorkspaceMode(registry, "bot");
      expect(registry.get(workspaceModeState.workspaceModeAtom)).toBe("bot");

      // Stale hydration resolves with "code" — must not revert UI or overwrite "bot".
      yield* Deferred.succeed(releaseLoad, persisted);
      yield* AtomRegistry.getResult(registry, preferencesState.preferencesAtom, {
        suspendOnWaiting: true,
      });
      expect(registry.get(workspaceModeState.workspaceModeAtom)).toBe("bot");

      yield* Effect.promise(() => savePromise);
      expect(registry.get(workspaceModeState.workspaceModeAtom)).toBe("bot");
      expect(persisted.workspaceMode).toBe("bot");

      unmount();
      registry.dispose();
    }),
  );

  it.effect("falls back to code when load fails without overwriting storage", () =>
    Effect.gen(function* () {
      const savePatch = vi.fn((patch: Partial<MobilePreferences.Preferences>) =>
        Effect.succeed({ ...patch }),
      );
      const { preferencesState, workspaceModeState } = makeWorkspaceModeHarness({
        load: Effect.fail(new MobilePreferences.MobilePreferencesLoadError({ cause: "boom" })),
        savePatch,
      });

      const registry = AtomRegistry.make();
      const unmount = registry.mount(workspaceModeState.workspaceModeAtom);
      yield* AtomRegistry.getResult(registry, preferencesState.preferencesAtom, {
        suspendOnWaiting: true,
      });

      expect(registry.get(workspaceModeState.workspaceModeAtom)).toBe("code");
      expect(savePatch).not.toHaveBeenCalled();

      unmount();
      registry.dispose();
    }),
  );
});
