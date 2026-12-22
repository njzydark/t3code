import { describe, expect, it } from "vite-plus/test";

import { createMemoryStorage, type StateStorage } from "../lib/storage";
import {
  createSidebarWorkspaceModeStore,
  DEFAULT_SIDEBAR_WORKSPACE_MODE,
  parseSidebarWorkspaceMode,
  SIDEBAR_WORKSPACE_MODE_STORAGE_KEY,
} from "./bots";

describe("sidebar workspace mode persistence", () => {
  it("normalizes unknown values to the default code mode", () => {
    expect(parseSidebarWorkspaceMode("bot")).toBe("bot");
    expect(parseSidebarWorkspaceMode("code")).toBe("code");
    expect(parseSidebarWorkspaceMode("legacy")).toBe(DEFAULT_SIDEBAR_WORKSPACE_MODE);
    expect(parseSidebarWorkspaceMode(null)).toBe(DEFAULT_SIDEBAR_WORKSPACE_MODE);
    expect(parseSidebarWorkspaceMode(123)).toBe(DEFAULT_SIDEBAR_WORKSPACE_MODE);
  });

  it("persists mode changes and restores them on cold start", () => {
    const storage = createMemoryStorage();

    const firstSession = createSidebarWorkspaceModeStore(storage);
    expect(firstSession.getState().mode).toBe("code");

    firstSession.getState().setMode("bot");
    expect(firstSession.getState().mode).toBe("bot");

    const secondSession = createSidebarWorkspaceModeStore(storage);
    expect(secondSession.getState().mode).toBe("bot");

    secondSession.getState().toggleMode();
    expect(secondSession.getState().mode).toBe("code");

    const thirdSession = createSidebarWorkspaceModeStore(storage);
    expect(thirdSession.getState().mode).toBe("code");
  });

  it("falls back safely when stored JSON or mode is invalid", () => {
    const invalidModeStorage = createMemoryStorage();
    invalidModeStorage.setItem(
      SIDEBAR_WORKSPACE_MODE_STORAGE_KEY,
      JSON.stringify({ state: { mode: "unexpected" }, version: 0 }),
    );
    expect(createSidebarWorkspaceModeStore(invalidModeStorage).getState().mode).toBe("code");

    const malformedJsonStorage = createMemoryStorage();
    malformedJsonStorage.setItem(SIDEBAR_WORKSPACE_MODE_STORAGE_KEY, "{not valid json");
    expect(createSidebarWorkspaceModeStore(malformedJsonStorage).getState().mode).toBe("code");
  });

  it("continues working in memory when storage throws", () => {
    const throwingStorage: StateStorage = {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: () => {
        throw new Error("storage blocked");
      },
    };

    const store = createSidebarWorkspaceModeStore(throwingStorage);
    expect(store.getState().mode).toBe("code");
    store.getState().setMode("bot");
    expect(store.getState().mode).toBe("bot");
  });
});
