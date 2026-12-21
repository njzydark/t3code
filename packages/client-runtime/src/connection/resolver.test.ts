import {
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
  type DesktopSshEnvironmentTarget,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ConnectionResolver from "./resolver.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import {
  BearerConnectionCredential,
  DpopConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
  type ConnectionProfile,
} from "./catalog.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import { BearerConnectionTarget, type ConnectionTarget } from "./model.ts";
import * as ConnectionProfileStore from "./profileStore.ts";
import * as RpcHttp from "../rpc/http.ts";
const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const ENDPOINT = {
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
};
const SSH_TARGET: DesktopSshEnvironmentTarget = {
  alias: "development",
  hostname: "development.example.test",
  username: "developer",
  port: 22,
};
function catalogEntry(
  target: ConnectionTarget,
  profile: Option.Option<ConnectionProfile> = Option.none(),
): ConnectionCatalogEntry {
  return { target, profile, enabled: true };
}
const makeDependencies = Effect.fn("TestConnectionResolver.makeDependencies")((options?: {
  readonly profiles?: ReadonlyArray<ConnectionProfile>;
  readonly profileStore?: ConnectionProfileStore.ConnectionProfileStore["Service"];
  readonly credentials?: ReadonlyArray<readonly [string, ConnectionCredential]>;
  readonly authorizeBearer?: RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]["authorizeBearer"];
  readonly authorizeDpop?: RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]["authorizeDpop"];
  readonly authorizeDirectDpop?: RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]["authorizeDirectDpop"];
  readonly primaryBearerToken?: string;
  readonly prepareSsh?: ClientCapabilities.SshEnvironmentGateway["Service"]["prepare"];
  readonly descriptorProtocolVersion?: number | null | undefined;
}) => {
  const profiles = new Map(
    (options?.profiles ?? []).map((profile) => [profile.connectionId, profile]),
  );
  const credentials = new Map(options?.credentials ?? []);

  const profileStore = ConnectionProfileStore.ConnectionProfileStore.of({
    get: (connectionId) => Effect.succeed(Option.fromNullishOr(profiles.get(connectionId))),
    put: (profile) => Effect.sync(() => void profiles.set(profile.connectionId, profile)),
    remove: (connectionId) => Effect.sync(() => void profiles.delete(connectionId)),
  });
  const credentialStore = ConnectionCredentialStore.ConnectionCredentialStore.of({
    get: (connectionId) => Effect.succeed(Option.fromNullishOr(credentials.get(connectionId))),
    put: (connectionId, credential) =>
      Effect.sync(() => void credentials.set(connectionId, credential)),
    remove: (connectionId) => Effect.sync(() => void credentials.delete(connectionId)),
  });
  const remote = RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization.of({
    authorizeBearer:
      options?.authorizeBearer ??
      ((input) =>
        Effect.succeed({
          environmentId: input.expectedEnvironmentId,
          label: "Authorized bearer environment",
          httpBaseUrl: input.httpBaseUrl,
          socketUrl: "wss://authorized.example.test/ws?wsTicket=bearer",
          httpAuthorization: {
            _tag: "Bearer" as const,
            token: input.bearerToken,
          },
        })),
    authorizeDpop:
      options?.authorizeDpop ??
      ((input) =>
        Effect.succeed({
          environmentId: input.expectedEnvironmentId,
          label: "Authorized relay environment",
          httpBaseUrl: ENDPOINT.httpBaseUrl,
          socketUrl: "wss://authorized.example.test/ws?wsTicket=dpop",
          httpAuthorization: {
            _tag: "Dpop" as const,
            accessToken: "dpop-access-token",
            expiresAtEpochMs: Number.MAX_SAFE_INTEGER,
          },
        })),
    authorizeDpopHttp: () => Effect.die("unused"),
    authorizeDirectDpop: options?.authorizeDirectDpop ?? (() => Effect.die("unused")),
    authorizeDirectDpopHttp: () => Effect.die("unused"),
    rememberCheckedDescriptor: () => Effect.void,
    renewDpopBeforeExpiry: () => Effect.die("unused"),
  });
  const ssh = ClientCapabilities.SshEnvironmentGateway.of({
    provision: () => Effect.die("unused"),
    prepare:
      options?.prepareSsh ??
      (() =>
        Effect.succeed({
          bootstrap: {
            target: SSH_TARGET,
            httpBaseUrl: "http://127.0.0.1:4010",
            wsBaseUrl: "ws://127.0.0.1:4010",
            pairingToken: null,
          },
          bearerToken: "ssh-bearer",
        })),
    disconnect: () => Effect.void,
  });

  const layerDependencies = Layer.mergeAll(
    RpcHttp.layerRemoteHttpClient((() =>
      Promise.resolve(
        Response.json({
          environmentId: ENVIRONMENT_ID,
          label: "Compatible environment",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0-test",
          ...(options?.descriptorProtocolVersion === undefined
            ? { orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION }
            : options.descriptorProtocolVersion === null
              ? {}
              : { orchestrationProtocolVersion: options.descriptorProtocolVersion }),
          capabilities: { repositoryIdentity: true },
        }),
      )) satisfies typeof fetch),
    Layer.succeed(
      ConnectionProfileStore.ConnectionProfileStore,
      options?.profileStore ?? profileStore,
    ),
    Layer.succeed(ConnectionCredentialStore.ConnectionCredentialStore, credentialStore),
    Layer.succeed(
      ClientCapabilities.PrimaryEnvironmentAuth,
      ClientCapabilities.PrimaryEnvironmentAuth.of({
        bearerToken: Effect.succeed(Option.fromNullishOr(options?.primaryBearerToken)),
      }),
    ),
    Layer.succeed(
      ClientCapabilities.ClientPresentation,
      ClientCapabilities.ClientPresentation.of({
        metadata: { label: "Test Client", deviceType: "desktop", surface: "web" },
      }),
    ),
    Layer.succeed(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization, remote),
    Layer.succeed(ClientCapabilities.SshEnvironmentGateway, ssh),
  );

  return Effect.succeed(ConnectionResolver.layer.pipe(Layer.provide(layerDependencies)));
});
describe("ConnectionResolver", () => {
  it.effect.each([
    { authorization: "bearer", learned: false },
    { authorization: "dpop", learned: false },
    { authorization: "bearer", learned: true },
    { authorization: "dpop", learned: true },
  ] as const)(
    "restores $authorization relay credentials (learned LAN: $learned)",
    ({ authorization, learned }) =>
      Effect.gen(function* () {
        const target = new BearerConnectionTarget({
          environmentId: ENVIRONMENT_ID,
          label: "Relay",
          connectionId: "self-relay",
        });
        const address = {
          relayUrl: "https://relay.example.com",
          route: "1234567890abcdef1234567890abcdef",
          peerId: "pinned-host",
        };
        const profile = new BearerConnectionProfile({
          connectionId: target.connectionId,
          environmentId: ENVIRONMENT_ID,
          label: "Relay",
          httpBaseUrl: `https://${address.route}.t3-relay.invalid`,
          wsBaseUrl: `wss://${address.route}.t3-relay.invalid`,
          selfHostedRelay: address,
        });
        const endpoint = learned
          ? { httpBaseUrl: "http://192.168.1.10:3773/", wsBaseUrl: "ws://192.168.1.10:3773/" }
          : { httpBaseUrl: "http://127.0.0.1:49123/", wsBaseUrl: "ws://127.0.0.1:49123/" };
        const selected = learned
          ? new BearerConnectionTarget({
              ...target,
              connectionId: `learned:${ENVIRONMENT_ID}:${endpoint.httpBaseUrl}@${target.connectionId}`,
            })
          : target;
        const selectedProfile = learned
          ? new BearerConnectionProfile({
              connectionId: selected.connectionId,
              environmentId: ENVIRONMENT_ID,
              label: "LAN",
              ...endpoint,
              learned: true,
              authorization: "self-hosted-relay",
            })
          : profile;
        const layerBroker = yield* makeDependencies({
          profiles: [profile],
          credentials: [
            [
              target.connectionId,
              authorization === "bearer"
                ? new BearerConnectionCredential({ token: "saved-session" })
                : new DpopConnectionCredential({
                    accessToken: "saved-session",
                    expiresAtEpochMs: Number.MAX_SAFE_INTEGER,
                  }),
            ],
          ],
          authorizeDirectDpop: (input) => {
            expect(input.httpBaseUrl).toBe(endpoint.httpBaseUrl);
            expect(input.wsBaseUrl).toBe(endpoint.wsBaseUrl);
            return Effect.succeed({
              environmentId: input.expectedEnvironmentId,
              label: "Relay",
              httpBaseUrl: input.httpBaseUrl,
              socketUrl: `${input.wsBaseUrl}ws`,
              httpAuthorization: {
                _tag: "Dpop",
                accessToken: "saved-session",
                expiresAtEpochMs: Number.MAX_SAFE_INTEGER,
              },
            });
          },
        });
        const broker = yield* ConnectionResolver.ConnectionResolver.pipe(
          Effect.provide(
            layerBroker.pipe(
              Layer.provide(
                Layer.succeed(ClientCapabilities.SelfHostedRelayGateway, {
                  prepare: () => Effect.succeed(endpoint),
                  disconnect: () => Effect.void,
                }),
              ),
            ),
          ),
        );
        const connection = broker.prepare(catalogEntry(selected, Option.some(selectedProfile)));
        if (learned && authorization === "bearer") {
          expect(yield* Effect.flip(connection)).toMatchObject({ reason: "configuration" });
          return;
        }
        const prepared = yield* connection;
        expect(prepared.httpBaseUrl).toBe(endpoint.httpBaseUrl);
        expect(prepared.httpAuthorization).toEqual(
          authorization === "bearer"
            ? { _tag: "Bearer", token: "saved-session" }
            : {
                _tag: "Dpop",
                accessToken: "saved-session",
                expiresAtEpochMs: Number.MAX_SAFE_INTEGER,
              },
        );
      }),
  );
});
