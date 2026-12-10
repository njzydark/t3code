import { createBotAtoms } from "@t3tools/client-runtime/state/bots";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";

export type MobileWorkspaceMode = "code" | "bot";

export const mobileWorkspaceModeAtom = Atom.make<MobileWorkspaceMode>("code");

export const botClients = createBotAtoms({
  runtime: connectionAtomRuntime,
  catalog: environmentCatalog.catalogValueAtom,
});
