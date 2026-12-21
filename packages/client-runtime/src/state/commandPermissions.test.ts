import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  AuthRelayConfigureScope,
  AuthRelayWriteScope,
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  WS_METHODS,
  type AuthSessionState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { createCommandPermissions } from "./commandPermissions.ts";
vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));
const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, string>>(AsyncResult.initial()),
);
const env = EnvironmentId.make("target");
const other = EnvironmentId.make("other");
const grant = (allowed: boolean): AuthSessionState => ({
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: allowed ? [AuthOrchestrationOperateScope] : [],
  permissions: allowed ? [AuthOrchestrationOperateScope] : [],
});
const runtime = Atom.runtime(
  Layer.succeed(EnvironmentRegistry, {
    run: (_id: EnvironmentId, effect: Effect.Effect<unknown>) => effect,
  } as unknown as EnvironmentRegistry["Service"]),
);
const setup = Effect.gen(function* () {
  const registry = AtomRegistry.make();
  registry.mount(sessions(env));
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  return registry;
});
describe("command permissions", () => {
  it.effect("requires destination grants to configure a relay or issue pairing links", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const registry = yield* setup;
        for (const [tag, permission, scope] of [
          [WS_METHODS.selfHostedRelayUpdate, AuthRelayConfigureScope, AuthRelayWriteScope],
          [WS_METHODS.selfHostedRelayForget, AuthRelayConfigureScope, AuthRelayWriteScope],
          [WS_METHODS.selfHostedRelayPair, AuthAccessWriteScope, AuthAccessWriteScope],
          [WS_METHODS.selfHostedRelayPush, AuthOrchestrationReadScope, AuthOrchestrationReadScope],
        ] as const) {
          const command = createCommandPermissions(runtime, tag);
          registry.set(sessions(env), AsyncResult.success(grant(true)));
          expect(registry.get(command.permissionAtom(env))).toBe(false);
          const denied = yield* command.authorize(registry, env).pipe(Effect.flip);
          expect(denied.requiredPermission).toBe(permission);
          expect(denied.requiredScope).toBe(scope);
          registry.set(
            sessions(env),
            AsyncResult.success({
              ...grant(false),
              scopes: [scope],
              permissions: [permission],
            }),
          );
          expect(registry.get(command.permissionAtom(env))).toBe(true);
          yield* command.authorize(registry, env);
          expect(registry.get(command.permissionAtom(other))).toBe(false);
        }
      }),
    ),
  );
});
