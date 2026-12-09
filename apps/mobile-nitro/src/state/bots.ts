import { createBotAtoms } from "@t3tools/client-runtime/state/bots";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentCatalog } from "./environments.ts";

export const botClients = createBotAtoms({
  runtime: connectionAtomRuntime,
  catalog: environmentCatalog.catalogValueAtom,
});
