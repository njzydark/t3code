import { RegistryContext } from "@effect/atom-react";
import {
  AuthStandardClientScopes,
  EnvironmentId,
  type AuthPairingCredentialResult,
  type SelfHostedRelayStatus,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { AuthorizedClientsHeaderAction, PairingClientsList } from "./AuthorizedClientsSettings";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  policiesAtom: null as unknown,
  relay: null as SelfHostedRelayStatus | null,
  create: vi.fn(),
  pair: vi.fn(),
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const [actual, { Atom }] = await Promise.all([original(), import("effect/reactivity")]);
  const policiesAtom = Atom.make<ReadonlyMap<string, ManagedPolicySummary>>(new Map());
  state.policiesAtom = policiesAtom;
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: Atom.family((environmentId: EnvironmentId) =>
        Atom.make((get) => {
          const managedPolicy = get(policiesAtom).get(environmentId);
          return managedPolicy === undefined ? undefined : { managedPolicy };
        }),
      ) as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    command.label === "self-hosted-relay:pair" ? state.pair : state.create) as never,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: state.relay, error: null, isPending: false })) as never,
}));
vi.mock(import("../../state/selfHostedRelay"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    ...actual,
    pairSelfHostedRelay: {
      ...actual.pairSelfHostedRelay,
      permissionAtom: (() => allowed) as never,
    },
  };
});

const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>) {
  state.primaryEnvironmentId = localId;
  appAtomRegistry.set(
    state.policiesAtom as Atom.Writable<ReadonlyMap<string, ManagedPolicySummary>>,
    new Map(policies),
  );
  state.relay = null;
  state.create.mockReset();
  state.pair.mockReset();
}

const renderHeader = (environmentId: EnvironmentId) =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <AuthorizedClientsHeaderAction
        environmentId={environmentId}
        onPairingLinkCreated={() => {}}
        clientSessions={null}
        isRevokingOtherClients={false}
        onRevokeOtherClients={() => {}}
        delegatableScopes={[]}
      />
    </RegistryContext.Provider>,
  );

describe("AuthorizedClientsHeaderAction", () => {
  const denial = managedCapabilityDenial(remoteClientsOff, "remoteClients")!;

  it("follows the selected service's policy, not the primary's", async () => {
    setup([[serviceId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("group", { name: denial })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeDisabled();
  });

  it("creates the link when Enter is pressed in the client label field", async () => {
    setup([]);
    state.create.mockReturnValue(new Promise(() => {}));
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <AuthorizedClientsHeaderAction
          environmentId={localId}
          onPairingLinkCreated={() => {}}
          clientSessions={null}
          isRevokingOtherClients={false}
          onRevokeOtherClients={() => {}}
          delegatableScopes={[...AuthStandardClientScopes]}
        />
      </RegistryContext.Provider>,
    );
    await screen.getByRole("button", { name: "Create link" }).click();
    const label = screen.getByPlaceholder("e.g. Living room iPad");
    await expect.element(label).toHaveFocus();
    await userEvent.keyboard("iPad{Enter}");

    await vi.waitFor(() => expect(state.create).toHaveBeenCalledTimes(1));
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ label: "iPad" }) }),
    );
  });

  it.each(["direct", "relay"] as const)(
    "shares a newly created %s link for the selected environment",
    async (connectionType) => {
      setup([]);
      state.relay = {
        relayUrl: "https://relay.example.test",
        enabled: true,
        hasRegistrationToken: true,
        phase: "connected",
        error: null,
      };
      const credential: AuthPairingCredentialResult = {
        id: "new-pairing-link",
        credential: "one-time-code",
        expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00Z"),
      };
      const url =
        "https://relay.example.test/pair#relay=1&route=1234567890abcdef1234567890abcdef&peer=12D3KooWTestHostIdentityForRelay&token=one-time-code";
      state.create.mockResolvedValue({ _tag: "Success", value: credential });
      state.pair.mockResolvedValue({ _tag: "Success", value: { ...credential, url } });
      const onCreated = vi.fn();
      await using screen = await render(
        <AuthorizedClientsHeaderAction
          environmentId={serviceId}
          onPairingLinkCreated={onCreated}
          clientSessions={null}
          isRevokingOtherClients={false}
          onRevokeOtherClients={() => {}}
          delegatableScopes={AuthStandardClientScopes}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: "Create link", exact: true }));
      if (connectionType === "relay") {
        await userEvent.click(screen.getByRole("combobox", { name: "Connection type" }));
        await userEvent.click(
          screen.getByRole("option", { name: "Self-hosted relay", exact: true }),
        );
      }
      await userEvent.click(
        screen.getByRole("dialog").getByRole("button", { name: "Create link", exact: true }),
      );
      await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
      const expectedInput = {
        environmentId: serviceId,
        input: { scopes: [...AuthStandardClientScopes] },
      };
      if (connectionType === "relay") {
        expect(state.pair).toHaveBeenCalledWith(expectedInput);
        expect(state.create).not.toHaveBeenCalled();
        expect(onCreated).toHaveBeenCalledWith({ ...credential, url }, url);
      } else {
        expect(state.create).toHaveBeenCalledWith(expectedInput);
        expect(state.pair).not.toHaveBeenCalled();
        expect(onCreated).toHaveBeenCalledWith(credential, undefined);
      }
    },
  );
});

describe("PairingClientsList", () => {
  const pairingLink = {
    id: "link-1",
    scopes: [...AuthStandardClientScopes],
    subject: "subject",
    createdAt: "2026-01-01T00:00:00.000Z",
    // Far enough out that the row never expires mid-test.
    expiresAt: "2999-01-01T00:00:00.000Z",
  };

  const list = (options: { endpointUrl: string | null; shareOpen: boolean }) => (
    <PairingClientsList
      servedByEnvironment={false}
      endpointUrl={options.endpointUrl}
      endpoints={[]}
      defaultEndpointKey={null}
      isLoading={false}
      pairingLinks={[pairingLink]}
      createdPairingUrls={new Map()}
      createdPairingCredentials={new Map([[pairingLink.id, "PAIRCODE"]])}
      sharedPairingLinkId={options.shareOpen ? pairingLink.id : null}
      clientSessions={[]}
      revokingPairingLinkId={null}
      revokingClientSessionId={null}
      onRevokePairingLink={() => {}}
      onRevokeClientSession={() => {}}
      canRevoke
    />
  );
  const renderList = (options: { endpointUrl: string | null; shareOpen: boolean }) =>
    render(list(options));

  it("confirms a copied pairing code on the button", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderList({ endpointUrl: null, shareOpen: false });

    await screen.getByRole("button", { name: "Copy code" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(write).toHaveBeenCalledWith("PAIRCODE");
  });

  it("confirms only the button whose value was copied", async () => {
    using _write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderList({
      endpointUrl: "http://192.168.1.5:3773",
      shareOpen: true,
    });

    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy code only" })).toBeVisible();
  });

  it("opens the share panel once a mounted row becomes the new link and copies without the Clipboard API", async () => {
    using _write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    using execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);
    const options = { endpointUrl: "http://192.168.1.5:3773", shareOpen: false };
    await using screen = await renderList(options);
    await expect.element(screen.getByRole("button", { name: "Copy link" })).not.toBeInTheDocument();

    await screen.rerender(list({ ...options, shareOpen: true }));
    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(execCommand).toHaveBeenCalledWith("copy");
  });
});
