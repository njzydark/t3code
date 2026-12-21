import {
  AuthStandardClientScopes,
  EnvironmentId,
  type AuthEnvironmentScope,
  type DpopFailureReason,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as RpcHttp from "../rpc/http.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import * as Persistence from "../platform/persistence.ts";
import { BearerConnectionCredential } from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import * as ConnectionDriver from "./driver.ts";
import { type ConnectionAttemptError } from "./model.ts";
import * as Onboarding from "./onboarding.ts";
import { preparePairingRegistration } from "./onboarding.ts";
import * as EnvironmentRegistry from "./registry.ts";
import * as ConnectionProfileStore from "./profileStore.ts";
import * as ConnectionWakeups from "./wakeups.ts";
const layerClientPresentation = Layer.succeed(
  ClientCapabilities.ClientPresentation,
  ClientCapabilities.ClientPresentation.of({
    metadata: {
      label: "T3 Code Test",
      deviceType: "desktop",
      os: "Test OS",
    },
  }),
);
function layerPairingHttp(
  calls: Array<{ readonly url: string; readonly init: RequestInit }>,
  options?: {
    readonly failDescriptor?: boolean;
    readonly failExchange?: boolean;
    readonly failExchangeDpopReason?: DpopFailureReason;
    readonly protocolVersion?: number;
    readonly selfUpdate?: boolean;
    readonly grantScopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly exchangeGate?: { readonly reached: () => void; readonly release: Promise<void> };
    readonly accessTokenRenewal?: boolean;
    readonly pendingExchanges?: number;
    readonly onPending?: () => void;
  },
) {
  const grantScopes = options?.grantScopes ?? AuthStandardClientScopes;
  let sessionScopes: ReadonlyArray<string> = [];
  let exchanges = 0;
  const fetchFn = ((input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });

    if (url.endsWith("/.well-known/t3/environment")) {
      if (options?.failDescriptor === true) {
        return Promise.resolve(
          Response.json({ message: "descriptor unavailable" }, { status: 503 }),
        );
      }
      return Promise.resolve(
        Response.json({
          environmentId: "environment-paired",
          label: "Paired environment",
          platform: {
            os: "linux",
            arch: "x64",
          },
          serverVersion: "0.0.0-test",
          orchestrationProtocolVersion: options?.protocolVersion ?? ORCHESTRATION_PROTOCOL_VERSION,
          capabilities: {
            repositoryIdentity: true,
            ...(options?.selfUpdate === true ? { serverSelfUpdate: "boot-service" } : {}),
            ...(options?.accessTokenRenewal === true ? { accessTokenRenewal: true } : {}),
          },
        }),
      );
    }

    if (url.endsWith("/oauth/token")) {
      if (exchanges++ < (options?.pendingExchanges ?? 0)) {
        options?.onPending?.();
        return Promise.resolve(
          Response.json(
            {
              _tag: "EnvironmentConnectApprovalPendingError",
              code: "connect_approval_pending",
              traceId: "pending-test",
            },
            { status: 403 },
          ),
        );
      }
      if (options?.failExchange === true) {
        return Promise.resolve(
          Response.json(
            {
              _tag: "EnvironmentAuthInvalidError",
              code: "auth_invalid",
              reason: "invalid_credential",
              ...(options.failExchangeDpopReason !== undefined
                ? { dpopFailureReason: options.failExchangeDpopReason }
                : {}),
              traceId: "trace-pairing-test",
            },
            { status: 401 },
          ),
        );
      }
      const body =
        init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body);
      const requestedScope = new URLSearchParams(body).get("scope");
      sessionScopes = requestedScope === null ? grantScopes : requestedScope.split(" ");
      if (!sessionScopes.every((scope) => grantScopes.some((granted) => granted === scope))) {
        return Promise.resolve(
          Response.json(
            {
              _tag: "EnvironmentRequestInvalidError",
              code: "invalid_request",
              reason: "scope_not_granted",
              traceId: "pairing-scope-test",
            },
            { status: 400 },
          ),
        );
      }
      const dpop = new Headers(init.headers).has("dpop");
      const granted = Response.json({
        access_token: dpop ? "dpop-token" : "bearer-token",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: dpop ? "DPoP" : "Bearer",
        expires_in: 3600,
        scope: sessionScopes.join(" "),
      });
      const gate = options?.exchangeGate;
      if (gate === undefined) return Promise.resolve(granted);
      gate.reached();
      return gate.release.then(() => granted);
    }

    if (url.endsWith("/api/self-hosted-relay/cancel"))
      return Promise.resolve(new Response(null, { status: 204 }));
    if (url.endsWith("/api/auth/session")) {
      return Promise.resolve(
        Response.json({
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["bearer-access-token"],
            sessionCookieName: "t3_session",
          },
          scopes: sessionScopes,
          sessionMethod: "bearer-access-token",
        }),
      );
    }

    return Promise.reject(new Error(`Unexpected request: ${url}`));
  }) satisfies typeof fetch;

  return RpcHttp.layerRemoteHttpClient(fetchFn);
}
function layerPairingOnboarding(
  options?: Parameters<typeof layerPairingHttp>[1],
  calls: Array<{ readonly url: string; readonly init: RequestInit }> = [],
  provision?: ClientCapabilities.SshEnvironmentGateway["Service"]["provision"],
  savedCredential?: BearerConnectionCredential,
) {
  const dependencies = Layer.mergeAll(
    layerClientPresentation,
    layerPairingHttp(calls, options),
    Layer.mock(Persistence.ConnectionTargetStore)({
      list: Effect.succeed([]),
      listDisabled: Effect.succeed([]),
      listLastConnectedRoutes: Effect.succeed(new Map()),
      listPinned: Effect.succeed([]),
    }),
    Layer.mock(Persistence.ConnectionRegistrationStore)({
      register: () => Effect.void,
      setEnabled: () => Effect.void,
      setLastConnectedRoute: () => Effect.void,
      setPinned: () => Effect.void,
    }),
    Layer.mock(Persistence.EnvironmentCacheStore)({}),
    Layer.mock(ConnectionProfileStore.ConnectionProfileStore)({}),
    Layer.mock(ConnectionCredentialStore.ConnectionCredentialStore)({
      get: () => Effect.succeed(Option.fromUndefinedOr(savedCredential)),
      put: () => Effect.void,
    }),
    Layer.mock(ClientCapabilities.SshEnvironmentGateway)(provision ? { provision } : {}),
    Layer.succeed(
      Connectivity.Connectivity,
      Connectivity.Connectivity.of({ status: Effect.succeed("online"), changes: Stream.never }),
    ),
    Layer.mock(ConnectionDriver.ConnectionDriver)({ connect: () => Effect.never }),
    Layer.succeed(
      ConnectionWakeups.ConnectionWakeups,
      ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
    ),
  );
  return Onboarding.layer.pipe(
    Layer.provideMerge(EnvironmentRegistry.layer.pipe(Layer.provideMerge(dependencies))),
  );
}
const PAIRING_INPUT = { host: "remote.example.test", pairingCode: "pairing-token" };
describe("connection onboarding", () => {
  it.effect("pairs through the relay resource prefix while persisting a stable pinned host", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      const route = "1234567890abcdef1234567890abcdef";
      const peerId = "12D3KooWTestHostIdentityForRelay";
      const base = `https://app.example.test/__t3_relay/${route}/`;
      const gateway = ClientCapabilities.SelfHostedRelayGateway.of({
        disconnect: () => Effect.void,
        prepare: () =>
          Effect.sync(() => {
            expect(calls).toEqual([]);
            return { httpBaseUrl: base, wsBaseUrl: base.replace(/^https:/, "wss:") };
          }),
      });
      const registration = yield* preparePairingRegistration({
        pairingUrl: `https://relay.example.test/pair#relay=1&route=${route}&peer=${peerId}&token=original-pairing-code`,
      }).pipe(
        Effect.provide(layerPairingOnboarding(undefined, calls)),
        Effect.provideService(ClientCapabilities.SelfHostedRelayGateway, gateway),
      );
      expect(calls.map((call) => call.url)).toEqual([
        `${base}.well-known/t3/environment`,
        `${base}oauth/token`,
      ]);
      expect(registration.profile).toMatchObject({
        httpBaseUrl: `https://${route}.t3-relay.invalid`,
        selfHostedRelay: { relayUrl: "https://relay.example.test", route, peerId },
      });
      const body = calls[1]!.init.body;
      const params = new URLSearchParams(
        body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body),
      );
      expect(params.get("subject_token")).toBe("original-pairing-code");
      expect(registration.credential).toMatchObject({
        _tag: "BearerConnectionCredential",
        token: "bearer-token",
      });
    }),
  );
  it.effect.each([undefined, "M4 MacBook Pro", "  "])(
    "prepares a persisted bearer registration with client label %s",
    (clientLabel) =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const registration = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
          ...(clientLabel === undefined ? {} : { clientLabel }),
        }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls)));

        expect(registration).toMatchObject({
          _tag: "BearerConnectionRegistration",
          target: {
            environmentId: "environment-paired",
            label: "Paired environment",
            connectionId: "bearer:environment-paired:https://remote.example.test",
          },
          profile: {
            environmentId: "environment-paired",
            label: "Paired environment",
            connectionId: "bearer:environment-paired:https://remote.example.test",
            httpBaseUrl: "https://remote.example.test/",
            wsBaseUrl: "wss://remote.example.test/",
          },
          credential: {
            token: "bearer-token",
          },
        });
        expect(calls.map((call) => call.url)).toEqual([
          "https://remote.example.test/.well-known/t3/environment",
          "https://remote.example.test/oauth/token",
        ]);

        const tokenRequest = calls.find((call) => call.url.endsWith("/oauth/token"));
        const tokenBody =
          tokenRequest?.init.body instanceof Uint8Array
            ? new TextDecoder().decode(tokenRequest.init.body)
            : String(tokenRequest?.init.body);
        const tokenParams = new URLSearchParams(tokenBody);
        expect(tokenParams.get("subject_token")).toBe("pairing-token");
        expect(tokenParams.has("scope")).toBe(false);
        expect(tokenParams.get("client_label")).toBe(clientLabel?.trim() || "T3 Code Test");
        expect(tokenParams.get("client_device_type")).toBe("desktop");
        expect(tokenParams.get("client_os")).toBe("Test OS");
      }),
  );
  it.effect.each(["approved", "denied", "cancelled", "expired"] as const)(
    "waits for Relay approval with fresh proofs and handles %s",
    (outcome) =>
      Effect.gen(function* () {
        const pending = yield* Deferred.make<
          void,
          ConnectionAttemptError | Persistence.ConnectionPersistenceError
        >();
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const proofs: string[] = [];
        const registration = yield* preparePairingRegistration({
          ...PAIRING_INPUT,
          requireDpop: true,
          approval: {
            verificationCode: "ABCD-EFGH",
            expiresAt: DateTime.makeUnsafe(600_000),
          },
        }).pipe(
          Effect.provide(
            Layer.merge(
              layerPairingOnboarding(
                {
                  accessTokenRenewal: true,
                  pendingExchanges: outcome === "expired" ? Infinity : 1,
                  onPending: () => {
                    Deferred.doneUnsafe(pending, Effect.void);
                  },
                  failExchange: outcome === "denied",
                },
                calls,
              ),
              Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, {
                thumbprint: Effect.succeed("device-key"),
                createProof: ({ url }) =>
                  Effect.sync(() => {
                    const proof = `proof-${proofs.length}:${url}`;
                    proofs.push(proof);
                    return proof;
                  }),
              }),
            ),
          ),
          Effect.onError((cause) => Deferred.failCause(pending, cause)),
          Effect.forkScoped,
        );
        yield* Deferred.await(pending);
        if (outcome === "cancelled") {
          yield* Fiber.interrupt(registration);
          expect(Exit.hasInterrupts(yield* Fiber.await(registration))).toBe(true);
        } else if (outcome === "expired") {
          yield* TestClock.adjust("10 minutes");
          expect(Exit.isFailure(yield* Fiber.await(registration))).toBe(true);
        } else {
          yield* TestClock.adjust("2 seconds");
          const result = yield* Fiber.await(registration);
          if (outcome === "approved") {
            expect(Exit.isSuccess(result)).toBe(true);
          } else expect(Exit.isFailure(result)).toBe(true);
          const exchanges = calls.filter((call) => call.url.endsWith("/oauth/token"));
          expect(exchanges).toHaveLength(2);
          expect(new Headers(exchanges[0]?.init.headers).get("dpop")).not.toBe(
            new Headers(exchanges[1]?.init.headers).get("dpop"),
          );
        }
        const cancellations = calls.filter((call) =>
          call.url.endsWith("/api/self-hosted-relay/cancel"),
        );
        expect(cancellations).toHaveLength(outcome === "approved" ? 0 : 1);
        expect(proofs.at(-1)).toContain(
          outcome === "approved" ? "/oauth/token" : "/api/self-hosted-relay/cancel",
        );
      }).pipe(Effect.scoped),
  );
  it.effect.each([
    { name: "a host that renews, with a device key", renews: true, signer: true, dpop: true },
    { name: "a host that renews, without a device key", renews: true, signer: false, dpop: false },
    { name: "an older host, with a device key", renews: false, signer: true, dpop: false },
  ])("pairs with $name as DPoP: $dpop", ({ renews, signer, dpop }) => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    return Effect.gen(function* () {
      const registration = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
        clientLabel: "M4 MacBook Pro",
      });
      expect(registration.credential).toMatchObject(
        dpop
          ? { _tag: "DpopConnectionCredential", accessToken: "dpop-token" }
          : { _tag: "BearerConnectionCredential", token: "bearer-token" },
      );
      const tokenBody = calls.find((call) => call.url.endsWith("/oauth/token"))!.init.body;
      const params = new URLSearchParams(
        tokenBody instanceof Uint8Array ? new TextDecoder().decode(tokenBody) : String(tokenBody),
      );
      expect(params.get("client_label")).toBe("M4 MacBook Pro");
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerPairingOnboarding({ accessTokenRenewal: renews }, calls),
          signer
            ? Layer.succeed(
                ManagedRelay.ManagedRelayDpopSigner,
                ManagedRelay.ManagedRelayDpopSigner.of({
                  thumbprint: Effect.succeed("device-key"),
                  createProof: (proof) => Effect.succeed(`proof:${proof.url}`),
                }),
              )
            : Layer.empty,
        ),
      ),
    );
  });
  it.effect.each([
    { renews: false, signer: true },
    { renews: true, signer: false },
  ])(
    "does not spend a group credential without DPoP (renewal: $renews, signer: $signer)",
    ({ renews, signer }) =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const error = yield* preparePairingRegistration({
          ...PAIRING_INPUT,
          requireDpop: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              layerPairingOnboarding({ accessTokenRenewal: renews }, calls),
              signer
                ? Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, {
                    thumbprint: Effect.succeed("device-key"),
                    createProof: () => Effect.succeed("proof"),
                  })
                : Layer.empty,
            ),
          ),
          Effect.flip,
        );
        expect(error).toMatchObject({ reason: "unsupported" });
        expect(calls.map((call) => call.url)).toEqual([
          "https://remote.example.test/.well-known/t3/environment",
        ]);
      }).pipe(Effect.scoped),
  );
  it.effect.each([false, true])(
    "refuses a different machine without disclosing the code (approval: %s)",
    (approval) =>
      Effect.gen(function* () {
        const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
        const error = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
          expectedEnvironmentId: EnvironmentId.make("some-other-machine"),
          ...(approval
            ? {
                approval: {
                  verificationCode: "ABCD-EFGH",
                  expiresAt: DateTime.makeUnsafe(600_000),
                },
              }
            : {}),
        }).pipe(
          Effect.provide(
            Layer.merge(
              layerPairingOnboarding(undefined, calls),
              Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, {
                thumbprint: Effect.succeed("device-key"),
                createProof: () => Effect.succeed("device-proof"),
              }),
            ),
          ),
          Effect.flip,
        );
        expect(error).toMatchObject({ reason: "configuration" });
        expect(error.message).toContain("different machine");
        expect(calls.map((call) => call.url)).toEqual([
          "https://remote.example.test/.well-known/t3/environment",
        ]);
      }),
  );
});
